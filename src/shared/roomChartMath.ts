import {
  TIMEFRAME_MS,
  type ChartDrawTool,
  type ChartTimeframe,
  type PhoenixCandle,
  type SyncedChartDrawing,
} from "./roomTypes";

export interface ChartPoint {
  timeMs: number;
  price: number;
}

export interface RoomChartGeometry {
  width: number;
  height: number;
  plotLeft: number;
  plotRight: number;
  plotTop: number;
  plotBottom: number;
  plotWidth: number;
  plotHeight: number;
  minTimeMs: number;
  maxTimeMs: number;
  stepMs: number;
  minPrice: number;
  maxPrice: number;
  candleWidth: number;
  timeToX: (timeMs: number) => number;
  xToTime: (x: number) => number;
  priceToY: (price: number) => number;
  yToPrice: (y: number) => number;
}

const FUTURE_CANDLE_SLOTS = 4;

export function buildRoomChartGeometry(params: {
  candles: PhoenixCandle[];
  drawings: SyncedChartDrawing[];
  markPrice: number;
  timeframe: ChartTimeframe;
  width: number;
  height: number;
}): RoomChartGeometry | null {
  const { candles, drawings, markPrice, timeframe, width, height } = params;
  if (candles.length === 0 || width <= 80 || height <= 60) return null;

  const plotLeft = 6;
  const plotRight = Math.max(plotLeft + 40, width - 54);
  const plotTop = 10;
  const plotBottom = Math.max(plotTop + 30, height - 12);
  const plotWidth = plotRight - plotLeft;
  const plotHeight = plotBottom - plotTop;

  const stepMs =
    candles.length >= 2 &&
    candles[candles.length - 1].openTimeMs > candles[candles.length - 2].openTimeMs
      ? candles[candles.length - 1].openTimeMs - candles[candles.length - 2].openTimeMs
      : (TIMEFRAME_MS[timeframe] ?? 300_000);

  const firstTime = candles[0].openTimeMs;
  const lastTime = candles[candles.length - 1].openTimeMs;
  const minTimeMs = firstTime - stepMs * 0.5;
  const maxTimeMs = lastTime + stepMs * (FUTURE_CANDLE_SLOTS + 0.5);
  const timeSpan = Math.max(stepMs, maxTimeMs - minTimeMs);

  let rawMin = Infinity;
  let rawMax = -Infinity;
  for (const c of candles) {
    if (c.low > 0 && c.low < rawMin) rawMin = c.low;
    if (c.high > 0 && c.high > rawMax) rawMax = c.high;
  }
  if (markPrice > 0) {
    if (markPrice < rawMin) rawMin = markPrice;
    if (markPrice > rawMax) rawMax = markPrice;
  }
  if (!Number.isFinite(rawMin) || !Number.isFinite(rawMax) || rawMax <= 0) return null;

  // Include nearby drawing prices (within 35% of candle range) so levels & setups stay visible
  const midPrice = (rawMin + rawMax) / 2;
  const nearbyLo = rawMin - midPrice * 0.35;
  const nearbyHi = rawMax + midPrice * 0.35;
  const includeIfNearby = (p: number) => {
    if (Number.isFinite(p) && p > 0 && p >= nearbyLo && p <= nearbyHi) {
      if (p < rawMin) rawMin = p;
      if (p > rawMax) rawMax = p;
    }
  };
  for (const d of drawings) {
    switch (d.type) {
      case "horizontal_level":
        includeIfNearby(d.price);
        break;
      case "position_setup":
        includeIfNearby(d.entryPrice);
        includeIfNearby(d.targetPrice);
        includeIfNearby(d.stopPrice);
        break;
      default:
        includeIfNearby(d.startPrice);
        includeIfNearby(d.endPrice);
        break;
    }
  }

  const baseSpan = Math.max(rawMax - rawMin, midPrice * 0.004, 1e-6);
  const pad = baseSpan * 0.12;
  const minPrice = Math.max(1e-8, rawMin - pad);
  const maxPrice = rawMax + pad;
  const priceSpan = Math.max(maxPrice - minPrice, 1e-8);

  const totalSlots = Math.max(6, candles.length + FUTURE_CANDLE_SLOTS);
  const candleWidth = Math.max(2, Math.min(7, (plotWidth / totalSlots) * 0.66));

  const timeToX = (t: number) => plotLeft + ((t - minTimeMs) / timeSpan) * plotWidth;
  const xToTime = (x: number) => {
    const frac = Math.max(0, Math.min(1, (x - plotLeft) / plotWidth));
    return Math.round(minTimeMs + frac * timeSpan);
  };
  const priceToY = (p: number) => plotTop + (1 - (p - minPrice) / priceSpan) * plotHeight;
  const yToPrice = (y: number) => {
    const frac = Math.max(0, Math.min(1, (y - plotTop) / plotHeight));
    return Math.max(1e-8, maxPrice - frac * priceSpan);
  };

  return {
    width,
    height,
    plotLeft,
    plotRight,
    plotTop,
    plotBottom,
    plotWidth,
    plotHeight,
    minTimeMs,
    maxTimeMs,
    stepMs,
    minPrice,
    maxPrice,
    candleWidth,
    timeToX,
    xToTime,
    priceToY,
    yToPrice,
  };
}

/**
 * Builds a valid Calovan Mobile / rooms-worker `SyncedChartDrawing` from a pointer gesture
 * on the compact collaborative Room chart.
 */
export function createSyncedDrawingFromGesture(params: {
  tool: Exclude<ChartDrawTool, "POINTER">;
  start: ChartPoint;
  end: ChartPoint;
  stepMs: number;
  authorId: string;
  id: string;
  nowMs?: number;
}): SyncedChartDrawing | null {
  const { tool, start, end, stepMs, authorId, id } = params;
  const nowMs = params.nowMs ?? Date.now();
  if (!Number.isFinite(start.price) || start.price <= 0) return null;

  const base = { id, authorId, updatedAtMs: nowMs, revision: 1 };

  if (tool === "LEVEL") {
    return {
      ...base,
      type: "horizontal_level",
      price: start.price,
    };
  }

  const endPrice = Number.isFinite(end.price) && end.price > 0 ? end.price : start.price;
  const minSpanMs = Math.max(stepMs * 3, 60_000);
  const startTimeMs = Math.min(start.timeMs, end.timeMs);
  const rawEndTimeMs = Math.max(start.timeMs, end.timeMs);
  const endTimeMs = rawEndTimeMs - startTimeMs >= stepMs ? rawEndTimeMs : startTimeMs + minSpanMs;

  if (tool === "TREND_LINE") {
    return {
      ...base,
      type: "trend_line",
      startTimeMs: start.timeMs,
      startPrice: start.price,
      endTimeMs:
        Math.abs(end.timeMs - start.timeMs) >= stepMs * 0.5 ? end.timeMs : start.timeMs + minSpanMs,
      endPrice,
    };
  }

  if (tool === "POSITION_SETUP") {
    const entryPrice = start.price;
    const delta = endPrice - entryPrice;
    const minMove = Math.max(entryPrice * 0.0025, 1e-6);
    const isMeaningfulDrag = Math.abs(delta) >= minMove;
    const targetPrice = isMeaningfulDrag ? endPrice : entryPrice * 1.015;
    const reward = targetPrice - entryPrice;
    const stopPrice = Math.max(entryPrice * 0.05, entryPrice - reward * 0.5);
    return {
      ...base,
      type: "position_setup",
      startTimeMs,
      endTimeMs: Math.max(endTimeMs, startTimeMs + stepMs * 5),
      entryPrice,
      targetPrice,
      stopPrice,
    };
  }

  if (tool === "RECTANGLE") {
    const fallbackSpread = Math.max(start.price * 0.008, 1e-6);
    const adjustedEnd =
      Math.abs(endPrice - start.price) >= start.price * 0.001
        ? endPrice
        : Math.max(1e-8, start.price - fallbackSpread);
    return {
      ...base,
      type: "rectangle",
      startTimeMs,
      startPrice: start.price,
      endTimeMs,
      endPrice: adjustedEnd,
    };
  }

  if (tool === "FIB_RETRACEMENT") {
    const fallbackSpread = Math.max(start.price * 0.015, 1e-6);
    const adjustedEnd =
      Math.abs(endPrice - start.price) >= start.price * 0.001
        ? endPrice
        : Math.max(1e-8, start.price - fallbackSpread);
    return {
      ...base,
      type: "fib_retracement",
      startTimeMs,
      startPrice: start.price,
      endTimeMs,
      endPrice: adjustedEnd,
    };
  }

  // PRICE_RANGE
  const fallbackSpread = Math.max(start.price * 0.01, 1e-6);
  const adjustedEnd =
    Math.abs(endPrice - start.price) >= start.price * 0.0005
      ? endPrice
      : start.price + fallbackSpread;
  return {
    ...base,
    type: "price_range",
    startTimeMs,
    startPrice: start.price,
    endTimeMs,
    endPrice: adjustedEnd,
  };
}

function pointToSegmentDistPx(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 1e-6) return Math.hypot(px - ax, py - ay);
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

/**
 * Finds the closest synced drawing near pointer coordinates `(x, y)` for 1-click selection/removal.
 */
export function hitTestSyncedDrawing(
  drawings: SyncedChartDrawing[],
  geom: RoomChartGeometry,
  x: number,
  y: number,
  thresholdPx = 10,
): SyncedChartDrawing | null {
  let best: SyncedChartDrawing | null = null;
  let bestDist = thresholdPx;

  for (let i = drawings.length - 1; i >= 0; i--) {
    const d = drawings[i];
    let dist = Infinity;
    if (d.type === "horizontal_level") {
      dist = Math.abs(y - geom.priceToY(d.price));
    } else if (d.type === "trend_line") {
      dist = pointToSegmentDistPx(
        x,
        y,
        geom.timeToX(d.startTimeMs),
        geom.priceToY(d.startPrice),
        geom.timeToX(d.endTimeMs),
        geom.priceToY(d.endPrice),
      );
    } else if (d.type === "position_setup") {
      const x1 = Math.min(geom.timeToX(d.startTimeMs), geom.timeToX(d.endTimeMs));
      const x2 = Math.max(geom.timeToX(d.startTimeMs), geom.timeToX(d.endTimeMs));
      const yEntry = geom.priceToY(d.entryPrice);
      const yTop = Math.min(geom.priceToY(d.targetPrice), geom.priceToY(d.stopPrice), yEntry);
      const yBot = Math.max(geom.priceToY(d.targetPrice), geom.priceToY(d.stopPrice), yEntry);
      if (x >= x1 - 4 && x <= x2 + 4 && y >= yTop - 4 && y <= yBot + 4) {
        dist = Math.min(Math.abs(y - yEntry), 6);
      }
    } else {
      const x1 = Math.min(geom.timeToX(d.startTimeMs), geom.timeToX(d.endTimeMs));
      const x2 = Math.max(geom.timeToX(d.startTimeMs), geom.timeToX(d.endTimeMs));
      const y1 = Math.min(geom.priceToY(d.startPrice), geom.priceToY(d.endPrice));
      const y2 = Math.max(geom.priceToY(d.startPrice), geom.priceToY(d.endPrice));
      if (x >= x1 - 4 && x <= x2 + 4 && y >= y1 - 4 && y <= y2 + 4) {
        dist = 5;
      }
    }

    if (dist <= bestDist) {
      bestDist = dist;
      best = d;
    }
  }

  return best;
}

export type DrawingDragHandle = "body" | "start" | "end" | "target" | "stop" | "entry";

/**
 * Translates or resizes an existing `SyncedChartDrawing` in response to a pointer drag
 * in Move/Select mode.
 */
export function moveSyncedDrawing(params: {
  origin: SyncedChartDrawing;
  handle: DrawingDragHandle;
  anchor: ChartPoint;
  current: ChartPoint;
  nowMs?: number;
  bumpRevision?: boolean;
}): SyncedChartDrawing {
  const { origin, handle, anchor, current } = params;
  const nowMs = params.nowMs ?? Date.now();
  const revision = params.bumpRevision ? origin.revision + 1 : origin.revision;
  const dTimeMs = Math.round(current.timeMs - anchor.timeMs);
  const dPrice = current.price - anchor.price;
  const clampPrice = (p: number) => Math.max(1e-8, p);

  if (origin.type === "horizontal_level") {
    return {
      ...origin,
      price: clampPrice(origin.price + dPrice),
      updatedAtMs: nowMs,
      revision,
    };
  }

  if (origin.type === "position_setup") {
    if (handle === "target") {
      return {
        ...origin,
        targetPrice: clampPrice(origin.targetPrice + dPrice),
        updatedAtMs: nowMs,
        revision,
      };
    }
    if (handle === "stop") {
      return {
        ...origin,
        stopPrice: clampPrice(origin.stopPrice + dPrice),
        updatedAtMs: nowMs,
        revision,
      };
    }
    if (handle === "entry") {
      return {
        ...origin,
        entryPrice: clampPrice(origin.entryPrice + dPrice),
        updatedAtMs: nowMs,
        revision,
      };
    }
    if (handle === "start") {
      return { ...origin, startTimeMs: origin.startTimeMs + dTimeMs, updatedAtMs: nowMs, revision };
    }
    if (handle === "end") {
      return { ...origin, endTimeMs: origin.endTimeMs + dTimeMs, updatedAtMs: nowMs, revision };
    }
    return {
      ...origin,
      startTimeMs: origin.startTimeMs + dTimeMs,
      endTimeMs: origin.endTimeMs + dTimeMs,
      entryPrice: clampPrice(origin.entryPrice + dPrice),
      targetPrice: clampPrice(origin.targetPrice + dPrice),
      stopPrice: clampPrice(origin.stopPrice + dPrice),
      updatedAtMs: nowMs,
      revision,
    };
  }

  // trend_line | rectangle | fib_retracement | price_range
  if (handle === "start") {
    return {
      ...origin,
      startTimeMs: origin.startTimeMs + dTimeMs,
      startPrice: clampPrice(origin.startPrice + dPrice),
      updatedAtMs: nowMs,
      revision,
    };
  }
  if (handle === "end") {
    return {
      ...origin,
      endTimeMs: origin.endTimeMs + dTimeMs,
      endPrice: clampPrice(origin.endPrice + dPrice),
      updatedAtMs: nowMs,
      revision,
    };
  }
  return {
    ...origin,
    startTimeMs: origin.startTimeMs + dTimeMs,
    startPrice: clampPrice(origin.startPrice + dPrice),
    endTimeMs: origin.endTimeMs + dTimeMs,
    endPrice: clampPrice(origin.endPrice + dPrice),
    updatedAtMs: nowMs,
    revision,
  };
}
