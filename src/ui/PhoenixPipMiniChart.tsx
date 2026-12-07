import React, { useEffect, useRef, useState } from "react";
import { formatPrice, roomParticipantDisplayLabel } from "../shared/identicon";
import type {
  PhoenixCandle,
  RoomParticipant,
  SyncedChartDrawing,
  SyncedRoomPosition,
} from "../shared/roomTypes";

interface PhoenixPipMiniChartProps {
  candles: PhoenixCandle[];
  markPrice: number;
  loading: boolean;
  drawings: SyncedChartDrawing[];
  positions: SyncedRoomPosition[];
  participants: RoomParticipant[];
  hostWindow?: Window | null;
  onPickPrice?: (price: number) => void;
}

function formatAxisPrice(price: number): string {
  if (!Number.isFinite(price) || price <= 0) return "";
  if (price >= 10_000) return price.toFixed(0);
  if (price >= 100) return price.toFixed(2);
  if (price >= 1) return price.toFixed(3);
  return price.toFixed(4);
}

export const PhoenixPipMiniChart: React.FC<PhoenixPipMiniChartProps> = ({
  candles,
  markPrice,
  loading,
  drawings,
  positions,
  participants,
  hostWindow,
  onPickPrice,
}) => {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [size, setSize] = useState({ width: 360, height: 154 });
  const [hoverY, setHoverY] = useState<number | null>(null);
  const priceBoundsRef = useRef<{ min: number; max: number; topPad: number; plotH: number }>({
    min: 0,
    max: 1,
    topPad: 10,
    plotH: 130,
  });

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const update = () => {
      const r = el.getBoundingClientRect();
      if (r.width > 20 && r.height > 20) {
        setSize({ width: Math.round(r.width), height: Math.round(r.height) });
      }
    };
    update();
    const RO =
      (hostWindow as unknown as { ResizeObserver?: typeof ResizeObserver } | null)
        ?.ResizeObserver ?? ResizeObserver;
    const obs = typeof RO === "function" ? new RO(update) : null;
    obs?.observe(el);
    return () => obs?.disconnect();
  }, [hostWindow]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const { width, height } = size;
    if (width <= 0 || height <= 0) return;

    const dpr = Math.min(hostWindow?.devicePixelRatio || window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);

    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);
    ctx.fillStyle = "#080808";
    ctx.fillRect(0, 0, width, height);

    const visible = candles.slice(-64);
    if (visible.length === 0) {
      ctx.fillStyle = "#737373";
      ctx.font = "500 11px -apple-system, BlinkMacSystemFont, Inter, sans-serif";
      ctx.textAlign = "center";
      ctx.fillText(
        loading ? "Streaming Phoenix candles…" : "Waiting for Phoenix market feed…",
        width / 2,
        height / 2,
      );
      return;
    }

    const axisW = 54;
    const plotW = Math.max(40, width - axisW - 6);
    const topPad = 10;
    const bottomPad = 12;
    const plotH = Math.max(40, height - topPad - bottomPad);

    let minP = Infinity;
    let maxP = -Infinity;
    for (const c of visible) {
      if (c.low < minP) minP = c.low;
      if (c.high > maxP) maxP = c.high;
    }
    if (markPrice > 0) {
      minP = Math.min(minP, markPrice);
      maxP = Math.max(maxP, markPrice);
    }

    // Include nearby room levels/setups/positions (within +/-18% of candle range so outliers don't flatten candles)
    const midRange = (minP + maxP) / 2;
    const nearMin = midRange * 0.82;
    const nearMax = midRange * 1.18;
    const includeNear = (p: number) => {
      if (Number.isFinite(p) && p >= nearMin && p <= nearMax) {
        minP = Math.min(minP, p);
        maxP = Math.max(maxP, p);
      }
    };
    for (const d of drawings) {
      if (d.type === "horizontal_level") includeNear(d.price);
      else if (d.type === "position_setup") {
        includeNear(d.entryPrice);
        includeNear(d.targetPrice);
        includeNear(d.stopPrice);
      }
    }
    for (const pos of positions) includeNear(pos.entryPrice);

    const span = Math.max(maxP - minP, midRange * 0.004 || 0.01);
    const pad = span * 0.1;
    const lo = minP - pad;
    const hi = maxP + pad;
    priceBoundsRef.current = { min: lo, max: hi, topPad, plotH };

    const priceToY = (p: number) => topPad + ((hi - p) / (hi - lo)) * plotH;

    // 1. Subtle horizontal grid + right price axis
    ctx.strokeStyle = "#171717";
    ctx.lineWidth = 1;
    ctx.font = "500 10px -apple-system, BlinkMacSystemFont, Inter, sans-serif";
    ctx.fillStyle = "#737373";
    ctx.textAlign = "left";
    const gridSteps = 4;
    for (let i = 0; i <= gridSteps; i++) {
      const frac = i / gridSteps;
      const y = Math.round(topPad + frac * plotH) + 0.5;
      const p = hi - frac * (hi - lo);
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(plotW, y);
      ctx.stroke();
      ctx.fillText(formatAxisPrice(p), plotW + 5, y + 3);
    }

    // 2. Room shared setups (subtle TP/SL zones + dashed levels)
    for (const d of drawings) {
      if (d.type === "position_setup") {
        const yEntry = priceToY(d.entryPrice);
        const yTp = priceToY(d.targetPrice);
        const ySl = priceToY(d.stopPrice);

        ctx.fillStyle = "rgba(196, 245, 100, 0.10)";
        ctx.fillRect(0, Math.min(yEntry, yTp), plotW, Math.abs(yTp - yEntry));
        ctx.fillStyle = "rgba(255, 118, 107, 0.10)";
        ctx.fillRect(0, Math.min(yEntry, ySl), plotW, Math.abs(ySl - yEntry));

        const drawSetupLine = (y: number, color: string, tag: string) => {
          if (y < topPad - 6 || y > height - bottomPad + 6) return;
          ctx.save();
          ctx.strokeStyle = color;
          ctx.lineWidth = 1;
          ctx.setLineDash([3, 3]);
          ctx.beginPath();
          ctx.moveTo(0, y);
          ctx.lineTo(plotW, y);
          ctx.stroke();
          ctx.fillStyle = color;
          ctx.font = "600 9px -apple-system, BlinkMacSystemFont, Inter, sans-serif";
          ctx.fillText(tag, 5, Math.max(10, y - 3));
          ctx.restore();
        };
        drawSetupLine(yTp, "#C4F564", `TP ${formatAxisPrice(d.targetPrice)}`);
        drawSetupLine(yEntry, "#64D9E7", `Entry ${formatAxisPrice(d.entryPrice)}`);
        drawSetupLine(ySl, "#FF766B", `SL ${formatAxisPrice(d.stopPrice)}`);
      } else if (d.type === "horizontal_level") {
        const y = priceToY(d.price);
        if (y >= topPad && y <= height - bottomPad) {
          ctx.save();
          ctx.strokeStyle = "#64D9E7";
          ctx.lineWidth = 1;
          ctx.setLineDash([4, 3]);
          ctx.beginPath();
          ctx.moveTo(0, y);
          ctx.lineTo(plotW, y);
          ctx.stroke();
          ctx.restore();
        }
      }
    }

    // 3. Candlesticks
    const stepX = plotW / Math.max(1, visible.length);
    const bodyW = Math.max(2, Math.min(8, Math.floor(stepX * 0.66)));
    for (let i = 0; i < visible.length; i++) {
      const c = visible[i];
      const cx = Math.round(i * stepX + stepX * 0.5);
      const yOpen = priceToY(c.open);
      const yClose = priceToY(c.close);
      const yHigh = priceToY(c.high);
      const yLow = priceToY(c.low);
      const bull = c.close >= c.open;
      const color = bull ? "#C4F564" : "#FF766B";

      ctx.strokeStyle = color;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(cx + 0.5, yHigh);
      ctx.lineTo(cx + 0.5, yLow);
      ctx.stroke();

      const bodyTop = Math.min(yOpen, yClose);
      const bodyH = Math.max(1.5, Math.abs(yClose - yOpen));
      ctx.fillStyle = color;
      ctx.fillRect(Math.round(cx - bodyW / 2), bodyTop, bodyW, bodyH);
    }

    // 4. Room open positions
    for (const pos of positions) {
      const y = priceToY(pos.entryPrice);
      if (y < topPad - 4 || y > height - bottomPad + 4) continue;
      const owner = participants.find((p) => p.id === pos.participantId);
      const who = pos.isSelf ? "You" : roomParticipantDisplayLabel(owner, pos.participantId);
      const color = pos.isLong ? "#C4F564" : "#FF766B";
      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = 1;
      ctx.setLineDash([2, 2]);
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(plotW, y);
      ctx.stroke();

      const tag = `${who} ${pos.isLong ? "L" : "S"} ${pos.leverage}x`;
      ctx.font = "600 9px -apple-system, BlinkMacSystemFont, Inter, sans-serif";
      const tw = ctx.measureText(tag).width;
      const bx = Math.max(4, plotW - tw - 12);
      const by = Math.max(3, Math.min(height - 17, y - 8));
      ctx.fillStyle = "#151515";
      ctx.strokeStyle = color;
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.roundRect(bx, by, tw + 8, 14, 4);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = color;
      ctx.fillText(tag, bx + 4, by + 10);
      ctx.restore();
    }

    // 5. Live mark price dashed line & right-axis pill
    const activePrice = markPrice > 0 ? markPrice : visible[visible.length - 1].close;
    const yMark = Math.max(topPad, Math.min(height - bottomPad, priceToY(activePrice)));
    ctx.save();
    ctx.strokeStyle = "rgba(196, 245, 100, 0.7)";
    ctx.lineWidth = 1;
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(0, yMark);
    ctx.lineTo(plotW, yMark);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = "#C4F564";
    ctx.beginPath();
    ctx.roundRect(plotW + 2, yMark - 8, axisW - 4, 16, 4);
    ctx.fill();
    ctx.fillStyle = "#0A0A0A";
    ctx.font = "700 10px -apple-system, BlinkMacSystemFont, Inter, sans-serif";
    ctx.fillText(formatAxisPrice(activePrice), plotW + 5, yMark + 3.5);
    ctx.restore();

    // 6. Interactive hover crosshair for click-to-set limit price
    if (hoverY !== null && hoverY >= topPad && hoverY <= height - bottomPad) {
      const hoverPrice = hi - ((hoverY - topPad) / plotH) * (hi - lo);
      ctx.save();
      ctx.strokeStyle = "rgba(100, 217, 231, 0.55)";
      ctx.lineWidth = 1;
      ctx.setLineDash([2, 2]);
      ctx.beginPath();
      ctx.moveTo(0, hoverY);
      ctx.lineTo(plotW, hoverY);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = "#1E292B";
      ctx.strokeStyle = "#64D9E7";
      ctx.beginPath();
      ctx.roundRect(plotW + 2, hoverY - 8, axisW - 4, 16, 4);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = "#64D9E7";
      ctx.font = "600 10px -apple-system, BlinkMacSystemFont, Inter, sans-serif";
      ctx.fillText(formatAxisPrice(hoverPrice), plotW + 5, hoverY + 3.5);
      ctx.restore();
    }
  }, [candles, markPrice, loading, drawings, positions, participants, size, hoverY, hostWindow]);

  const yToPrice = (clientY: number): number | null => {
    const el = canvasRef.current;
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    const localY = clientY - rect.top;
    const { min, max, topPad, plotH } = priceBoundsRef.current;
    if (max <= min || plotH <= 0) return null;
    const frac = Math.max(0, Math.min(1, (localY - topPad) / plotH));
    return max - frac * (max - min);
  };

  return (
    <div
      ref={wrapRef}
      style={{
        position: "relative",
        width: "100%",
        height: 154,
        borderRadius: 10,
        overflow: "hidden",
        border: "1px solid #1C1C1C",
        cursor: onPickPrice ? "crosshair" : "default",
      }}
      title={onPickPrice ? "Click price level to populate Limit Price" : undefined}
    >
      <canvas
        ref={canvasRef}
        style={{ width: "100%", height: "100%", display: "block" }}
        onMouseMove={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          setHoverY(e.clientY - rect.top);
        }}
        onMouseLeave={() => setHoverY(null)}
        onClick={(e) => {
          if (!onPickPrice) return;
          const p = yToPrice(e.clientY);
          if (p && Number.isFinite(p) && p > 0) {
            onPickPrice(p);
          }
        }}
      />
      {markPrice > 0 && hoverY !== null && (
        <div
          style={{
            position: "absolute",
            left: 6,
            top: 4,
            fontSize: 10,
            color: "#64D9E7",
            background: "rgba(10,10,10,0.82)",
            padding: "2px 6px",
            borderRadius: 6,
            pointerEvents: "none",
          }}
        >
          Click to set limit · Mark {formatPrice(markPrice)}
        </div>
      )}
    </div>
  );
};
