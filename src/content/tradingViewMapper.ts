import {
  TIMEFRAME_MS,
  type ChartTimeframe,
  type RoomViewport,
  type SyncedChartDrawing,
} from "../shared/roomTypes";

export interface TvPoint {
  time: number;
  price: number;
}

export interface TvShapeSpec {
  shape: string;
  points: TvPoint[];
  text?: string;
  overrides: Record<string, unknown>;
  lock: boolean;
  disableSelection: boolean;
  disableSave: true;
  disableUndo: true;
  filled?: boolean;
}

export interface TvRiskRewardPrices {
  entryPrice?: number;
  targetPrice?: number;
  stopPrice?: number;
}

const CALOVAN_TO_TV_RESOLUTION: Record<ChartTimeframe, string> = {
  ONE_MINUTE: "1",
  FIVE_MINUTES: "5",
  FIFTEEN_MINUTES: "15",
  THIRTY_MINUTES: "30",
  ONE_HOUR: "60",
  TWO_HOURS: "120",
  FOUR_HOURS: "240",
  EIGHT_HOURS: "480",
  TWELVE_HOURS: "720",
  ONE_DAY: "1D",
  ONE_WEEK: "1W",
  ONE_MONTH: "1M",
};

const TV_RESOLUTION_TO_CALOVAN: Record<string, ChartTimeframe> = {
  "1": "ONE_MINUTE",
  "1m": "ONE_MINUTE",
  "5": "FIVE_MINUTES",
  "5m": "FIVE_MINUTES",
  "15": "FIFTEEN_MINUTES",
  "15m": "FIFTEEN_MINUTES",
  "30": "THIRTY_MINUTES",
  "30m": "THIRTY_MINUTES",
  "60": "ONE_HOUR",
  "1h": "ONE_HOUR",
  "1H": "ONE_HOUR",
  "120": "TWO_HOURS",
  "2h": "TWO_HOURS",
  "2H": "TWO_HOURS",
  "240": "FOUR_HOURS",
  "4h": "FOUR_HOURS",
  "4H": "FOUR_HOURS",
  "480": "EIGHT_HOURS",
  "8h": "EIGHT_HOURS",
  "8H": "EIGHT_HOURS",
  "720": "TWELVE_HOURS",
  "12h": "TWELVE_HOURS",
  "12H": "TWELVE_HOURS",
  D: "ONE_DAY",
  "1D": "ONE_DAY",
  "1d": "ONE_DAY",
  W: "ONE_WEEK",
  "1W": "ONE_WEEK",
  "1w": "ONE_WEEK",
  M: "ONE_MONTH",
  "1M": "ONE_MONTH",
};

export function calovanTimeframeToTvResolution(timeframe: ChartTimeframe): string {
  return CALOVAN_TO_TV_RESOLUTION[timeframe] ?? "5";
}

export function tvResolutionToCalovanTimeframe(resolution: string): ChartTimeframe | null {
  const clean = resolution.trim();
  if (!clean) return null;
  return TV_RESOLUTION_TO_CALOVAN[clean] ?? TV_RESOLUTION_TO_CALOVAN[clean.toUpperCase()] ?? null;
}

export function tvResolutionDurationSec(resolution: string): number {
  const tf = tvResolutionToCalovanTimeframe(resolution);
  if (tf) return Math.max(60, Math.round(TIMEFRAME_MS[tf] / 1000));
  const mins = Number(resolution);
  if (Number.isFinite(mins) && mins > 0) return Math.round(mins * 60);
  return 300;
}

export interface TvVisibleRange {
  from: number;
  to: number;
}

/**
 * Converts a TradingView visible range (Unix seconds) into a scale-invariant domain-space
 * RoomViewport so ultrawide, laptop, split-screen, and mobile clients stay aligned.
 */
export function visibleRangeToRoomViewport(
  range: TvVisibleRange,
  resolution: string,
  updatedAtMs: number = Date.now(),
): RoomViewport | null {
  if (!Number.isFinite(range.from) || !Number.isFinite(range.to) || range.to <= range.from) {
    return null;
  }
  const timeframe = tvResolutionToCalovanTimeframe(resolution);
  if (!timeframe) return null;
  const barSec = Math.max(60, Math.round(TIMEFRAME_MS[timeframe] / 1000));
  const rawCandles = Math.round((range.to - range.from) / barSec);
  const visibleCandles = Math.max(12, Math.min(400, rawCandles));
  return {
    timeframe,
    rightTimeMs: Math.round(range.to * 1000),
    visibleCandles,
    updatedAtMs,
  };
}

/**
 * Translates a presenter's RoomViewport into a readable TradingView visible range adapted
 * to the local viewer's actual chart pane pixel width (prevents unreadable squished bars
 * on narrow/split screens and oversized bars when translating mobile -> ultrawide).
 */
export function computeResponsiveVisibleRange(
  viewport: RoomViewport,
  paneWidthPx: number,
): TvVisibleRange | null {
  if (!viewport.rightTimeMs || !Number.isFinite(viewport.rightTimeMs) || viewport.rightTimeMs <= 0) {
    return null;
  }
  const barSec = Math.max(60, Math.round(TIMEFRAME_MS[viewport.timeframe] / 1000));
  const safeWidth = Number.isFinite(paneWidthPx) && paneWidthPx >= 120 ? paneWidthPx : 800;

  // Keep candle pitch strictly between 4.5px (narrow split-screen) and 26px (wide monitors)
  const minReadableCandles = Math.max(12, Math.floor(safeWidth / 26));
  const maxReadableCandles = Math.max(24, Math.floor(safeWidth / 4.5));
  const requested =
    viewport.visibleCandles && Number.isFinite(viewport.visibleCandles)
      ? viewport.visibleCandles
      : 90;
  const adaptedCandles = Math.max(minReadableCandles, Math.min(requested, maxReadableCandles));

  const to = Math.round(viewport.rightTimeMs / 1000);
  const from = to - adaptedCandles * barSec;
  if (from >= to) return null;
  return { from, to };
}

/**
 * Deadband check preventing tiny rounding jitter or zoom oscillations when syncing ranges.
 */
export function shouldSyncVisibleRange(
  current: TvVisibleRange | null | undefined,
  target: TvVisibleRange,
  timeframe: ChartTimeframe,
): boolean {
  if (!current || !Number.isFinite(current.from) || !Number.isFinite(current.to)) return true;
  const barSec = Math.max(60, Math.round(TIMEFRAME_MS[timeframe] / 1000));
  const rightDelta = Math.abs(target.to - current.to);
  if (rightDelta >= barSec * 1.5) return true;
  const targetSpan = Math.max(barSec, target.to - target.from);
  const currentSpan = Math.max(barSec, current.to - current.from);
  return Math.abs(targetSpan - currentSpan) >= Math.max(barSec * 3, targetSpan * 0.14);
}

export function snapTimeMsToCandleOpen(timeMs: number, intervalMs: number): number {
  if (!Number.isFinite(timeMs) || timeMs <= 0) return 0;
  // Preserve calendar week/month boundaries (> 1 day); snap 1m..1D cleanly onto exact UTC bar opens.
  if (!Number.isFinite(intervalMs) || intervalMs <= 0 || intervalMs > 86_400_000) {
    return Math.round(timeMs);
  }
  return Math.max(0, Math.round(timeMs / intervalMs) * intervalMs);
}

export function snapTimeSecToBarOpen(timeSec: number, barSec: number): number {
  if (!Number.isFinite(timeSec) || timeSec <= 0) return 0;
  if (!Number.isFinite(barSec) || barSec <= 0 || barSec > 86_400) {
    return Math.round(timeSec);
  }
  return Math.max(0, Math.round(timeSec / barSec) * barSec);
}

/**
 * Dynamic fallback tick size scaled by price magnitude so sub-cent assets (e.g. BONK/PEPE)
 * keep >= 5 significant digits when TradingView's symbolExt() isn't ready yet.
 */
export function inferFallbackTickSize(referencePrice: number): number {
  if (!Number.isFinite(referencePrice) || referencePrice <= 0) return 0.01;
  if (referencePrice >= 1_000) return 0.1;
  const exp = Math.floor(Math.log10(referencePrice)) - 4;
  return Math.min(0.1, Math.max(1e-10, Math.pow(10, exp)));
}

/**
 * Scales the minimum visual span of a TradingView position_setup box to the active chart
 * timeframe so setups never collapse into an unselectable 1-pixel sliver on 1H/4H/1D charts.
 */
export function minPositionSetupSpanSec(barSec?: number): number {
  if (barSec && Number.isFinite(barSec) && barSec > 0) {
    return Math.max(60, Math.round(barSec * 3));
  }
  return 60;
}

export interface TvOffscreenDrawingsSummary {
  leftCount: number;
  rightCount: number;
  nearestLeftTimeSec: number | null;
  nearestRightTimeSec: number | null;
  abovePrice: number | null;
  belowPrice: number | null;
  aboveTimeSec: number | null;
  belowTimeSec: number | null;
}

/**
 * Mirrors Calovan Mobile's computeOffscreenDrawings + computeOffscreenVerticalPrices so desktop
 * Phoenix traders immediately see indicators for drawings outside their current pan/zoom window.
 */
export function computeTvOffscreenDrawings(
  drawings: SyncedChartDrawing[],
  bounds: {
    fromSec: number;
    toSec: number;
    minPrice?: number | null;
    maxPrice?: number | null;
  },
): TvOffscreenDrawingsSummary {
  let leftCount = 0;
  let rightCount = 0;
  let bestLeftEdgeSec = -Infinity;
  let nearestLeftTimeSec: number | null = null;
  let bestRightEdgeSec = Infinity;
  let nearestRightTimeSec: number | null = null;

  let abovePrice: number | null = null;
  let belowPrice: number | null = null;
  let aboveTimeSec: number | null = null;
  let belowTimeSec: number | null = null;

  const hasValidTime =
    Number.isFinite(bounds.fromSec) &&
    Number.isFinite(bounds.toSec) &&
    bounds.toSec > bounds.fromSec;
  const hasValidPrice =
    typeof bounds.minPrice === "number" &&
    typeof bounds.maxPrice === "number" &&
    Number.isFinite(bounds.minPrice) &&
    Number.isFinite(bounds.maxPrice) &&
    bounds.maxPrice > bounds.minPrice;

  const considerVertical = (price: number, timeSec: number | null) => {
    if (!hasValidPrice || !Number.isFinite(price) || price <= 0) return;
    if (price > bounds.maxPrice! && (abovePrice === null || price < abovePrice)) {
      abovePrice = price;
      aboveTimeSec = timeSec;
    } else if (price < bounds.minPrice! && (belowPrice === null || price > belowPrice)) {
      belowPrice = price;
      belowTimeSec = timeSec;
    }
  };

  for (const d of drawings) {
    if (d.type === "horizontal_level") {
      considerVertical(d.price, null);
      continue;
    }

    const minSec = Math.min(d.startTimeMs, d.endTimeMs) / 1000;
    const maxSec = Math.max(d.startTimeMs, d.endTimeMs) / 1000;
    const midSec = (minSec + maxSec) / 2;

    if (hasValidTime) {
      if (maxSec < bounds.fromSec) {
        leftCount++;
        if (maxSec > bestLeftEdgeSec) {
          bestLeftEdgeSec = maxSec;
          nearestLeftTimeSec = midSec;
        }
        continue;
      }
      if (minSec > bounds.toSec) {
        rightCount++;
        if (minSec < bestRightEdgeSec) {
          bestRightEdgeSec = minSec;
          nearestRightTimeSec = midSec;
        }
        continue;
      }
    }

    // Horizontally within the visible window: check if off-screen vertically
    if (d.type === "position_setup") {
      considerVertical(d.entryPrice, midSec);
    } else {
      const hi = Math.max(d.startPrice, d.endPrice);
      const lo = Math.min(d.startPrice, d.endPrice);
      if (hasValidPrice && lo > bounds.maxPrice!) {
        considerVertical(lo, midSec);
      } else if (hasValidPrice && hi < bounds.minPrice!) {
        considerVertical(hi, midSec);
      }
    }
  }

  return {
    leftCount,
    rightCount,
    nearestLeftTimeSec,
    nearestRightTimeSec,
    abovePrice,
    belowPrice,
    aboveTimeSec,
    belowTimeSec,
  };
}

export function computeJumpRangeForTime(
  currentRange: TvVisibleRange,
  targetTimeSec: number,
  barSec: number,
): TvVisibleRange {
  const safeBarSec = Number.isFinite(barSec) && barSec > 0 ? barSec : 300;
  const currentSpan =
    Number.isFinite(currentRange.from) &&
    Number.isFinite(currentRange.to) &&
    currentRange.to > currentRange.from
      ? currentRange.to - currentRange.from
      : safeBarSec * 60;
  const span = Math.max(safeBarSec * 12, currentSpan);
  const half = span * 0.5;
  return {
    from: Math.round(targetTimeSec - half),
    to: Math.round(targetTimeSec + half),
  };
}

export function getDrawingBadgeAnchor(
  drawing: SyncedChartDrawing,
  fallbackAnchorTimeSec: number,
): { timeSec: number; price: number } {
  if (drawing.type === "horizontal_level") {
    return { timeSec: fallbackAnchorTimeSec, price: drawing.price };
  }
  const midTimeSec = (drawing.startTimeMs + drawing.endTimeMs) / 2000;
  if (drawing.type === "position_setup") {
    return {
      timeSec: midTimeSec,
      price: Math.max(drawing.entryPrice, drawing.targetPrice, drawing.stopPrice),
    };
  }
  return {
    timeSec: midTimeSec,
    price: Math.max(drawing.startPrice, drawing.endPrice),
  };
}

function roundSig(n: number): string {
  if (!Number.isFinite(n) || n === 0) return "0";
  return Number(n.toPrecision(6)).toString();
}

/** Canonical geometry signature used to prevent redundant TV updates & echo loops. */
export function drawingGeometrySignature(d: SyncedChartDrawing): string {
  switch (d.type) {
    case "horizontal_level":
      return `hl:${roundSig(d.price)}`;
    case "position_setup":
      return `ps:${Math.round(d.startTimeMs / 1000)}:${Math.round(d.endTimeMs / 1000)}:${roundSig(d.entryPrice)}:${roundSig(d.targetPrice)}:${roundSig(d.stopPrice)}`;
    case "trend_line":
    case "rectangle":
    case "fib_retracement":
    case "price_range":
      return `${d.type}:${Math.round(d.startTimeMs / 1000)}:${roundSig(d.startPrice)}:${Math.round(d.endTimeMs / 1000)}:${roundSig(d.endPrice)}`;
  }
}

export function calovanDrawingToTvSpec(
  drawing: SyncedChartDrawing,
  opts: {
    tickSize: number;
    anchorTimeSec: number;
    canEdit: boolean;
    authorLabel?: string;
    barSec?: number;
  },
): TvShapeSpec {
  const refPrice =
    drawing.type === "horizontal_level"
      ? drawing.price
      : drawing.type === "position_setup"
        ? drawing.entryPrice
        : drawing.startPrice;
  const tickSize =
    opts.tickSize > 0 && Number.isFinite(opts.tickSize)
      ? opts.tickSize
      : inferFallbackTickSize(refPrice);
  const snapSec = (ms: number) => {
    const rawSec = Math.round(ms / 1000);
    return opts.barSec ? snapTimeSecToBarOpen(rawSec, opts.barSec) : rawSec;
  };
  const baseFlags = {
    lock: !opts.canEdit,
    disableSelection: !opts.canEdit,
    disableSave: true as const,
    disableUndo: true as const,
  };

  switch (drawing.type) {
    case "horizontal_level":
      return {
        ...baseFlags,
        shape: "horizontal_line",
        points: [{ time: Math.round(opts.anchorTimeSec), price: drawing.price }],
        text: opts.authorLabel ? `${opts.authorLabel}` : "",
        overrides: {
          linecolor: "#64D9E7",
          linewidth: 2,
          linestyle: 0,
          showLabel: Boolean(opts.authorLabel),
          textcolor: "#64D9E7",
          horzLabelsAlign: "right",
          vertLabelsAlign: "bottom",
        },
      };

    case "trend_line":
      return {
        ...baseFlags,
        shape: "trend_line",
        points: [
          { time: snapSec(drawing.startTimeMs), price: drawing.startPrice },
          { time: snapSec(drawing.endTimeMs), price: drawing.endPrice },
        ],
        overrides: {
          linecolor: "#64D9E7",
          linewidth: 2,
        },
      };

    case "rectangle":
      return {
        ...baseFlags,
        shape: "rectangle",
        filled: true,
        points: [
          { time: snapSec(drawing.startTimeMs), price: drawing.startPrice },
          { time: snapSec(drawing.endTimeMs), price: drawing.endPrice },
        ],
        overrides: {
          color: "#64D9E7",
          backgroundColor: "rgba(100, 217, 231, 0.14)",
          fillBackground: true,
          transparency: 86,
          linewidth: 1,
        },
      };

    case "fib_retracement":
      return {
        ...baseFlags,
        shape: "fib_retracement",
        points: [
          { time: snapSec(drawing.startTimeMs), price: drawing.startPrice },
          { time: snapSec(drawing.endTimeMs), price: drawing.endPrice },
        ],
        overrides: {
          "trendline.color": "#64D9E7",
        },
      };

    case "price_range":
      return {
        ...baseFlags,
        shape: "price_range",
        filled: true,
        points: [
          { time: snapSec(drawing.startTimeMs), price: drawing.startPrice },
          { time: snapSec(drawing.endTimeMs), price: drawing.endPrice },
        ],
        overrides: {
          linecolor: "#C4F564",
          backgroundColor: "rgba(196, 245, 100, 0.14)",
          fillBackground: true,
        },
      };

    case "position_setup": {
      const isLong = drawing.targetPrice >= drawing.entryPrice;
      const startSec = snapSec(drawing.startTimeMs);
      const minSpan = minPositionSetupSpanSec(opts.barSec);
      const endSec = Math.max(startSec + minSpan, snapSec(drawing.endTimeMs));
      const profitLevel = Math.max(
        1,
        Math.round(Math.abs(drawing.targetPrice - drawing.entryPrice) / tickSize),
      );
      const stopLevel = Math.max(
        1,
        Math.round(Math.abs(drawing.entryPrice - drawing.stopPrice) / tickSize),
      );
      return {
        ...baseFlags,
        shape: isLong ? "long_position" : "short_position",
        filled: true,
        points: [
          { time: startSec, price: drawing.entryPrice },
          { time: endSec, price: drawing.entryPrice },
        ],
        overrides: {
          profitLevel,
          stopLevel,
          linecolor: isLong ? "#C4F564" : "#FF766B",
          profitBackground: "rgba(196, 245, 100, 0.18)",
          stopBackground: "rgba(255, 118, 107, 0.18)",
          alwaysShowStats: true,
        },
      };
    }
  }
}

export function normalizeTvToolKind(
  toolName: string,
):
  | "horizontal_level"
  | "trend_line"
  | "rectangle"
  | "fib_retracement"
  | "price_range"
  | "long_position"
  | "short_position"
  | null {
  switch (toolName) {
    case "horizontal_line":
    case "horizontal_ray":
    case "LineToolHorzLine":
    case "LineToolHorzRay":
      return "horizontal_level";

    case "trend_line":
    case "ray":
    case "extended":
    case "arrow":
    case "info_line":
    case "trend_angle":
    case "LineToolTrendLine":
    case "LineToolRay":
    case "LineToolExtended":
    case "LineToolArrow":
    case "LineToolInfoLine":
    case "LineToolTrendAngle":
      return "trend_line";

    case "rectangle":
    case "rotated_rectangle":
    case "LineToolRectangle":
    case "LineToolRotatedRectangle":
      return "rectangle";

    case "fib_retracement":
    case "LineToolFibRetracement":
      return "fib_retracement";

    case "price_range":
    case "date_and_price_range":
    case "LineToolPriceRange":
    case "LineToolDateAndPriceRange":
      return "price_range";

    case "long_position":
    case "LineToolRiskRewardLong":
      return "long_position";

    case "short_position":
    case "LineToolRiskRewardShort":
      return "short_position";

    default:
      return null;
  }
}

export function tvShapeToCalovanDrawing(
  toolName: string,
  points: TvPoint[],
  properties: Record<string, unknown> | null | undefined,
  meta: {
    id: string;
    authorId: string;
    revision: number;
    tickSize: number;
    defaultSpanSec: number;
    barSec?: number;
    nowMs?: number;
    riskRewardPrices?: TvRiskRewardPrices;
  },
): SyncedChartDrawing | null {
  const kind = normalizeTvToolKind(toolName);
  if (!kind || points.length === 0) return null;

  const p0 = points[0];
  if (!p0 || !Number.isFinite(p0.price)) return null;
  const nowMs = meta.nowMs ?? Date.now();
  const snapSec = (rawSec: number) =>
    meta.barSec ? snapTimeSecToBarOpen(rawSec, meta.barSec) : Math.round(rawSec);
  const base = {
    id: meta.id,
    authorId: meta.authorId,
    updatedAtMs: nowMs,
    revision: meta.revision,
  };

  if (kind === "horizontal_level") {
    return {
      ...base,
      type: "horizontal_level",
      price: p0.price,
    };
  }

  if (kind === "long_position" || kind === "short_position") {
    const isLong = kind === "long_position";
    const rr = meta.riskRewardPrices;
    const entryPrice =
      rr?.entryPrice !== undefined && Number.isFinite(rr.entryPrice) && rr.entryPrice > 0
        ? rr.entryPrice
        : p0.price;
    const tickSize =
      meta.tickSize > 0 && Number.isFinite(meta.tickSize)
        ? meta.tickSize
        : inferFallbackTickSize(entryPrice);

    const rawStartSec = Number.isFinite(p0.time) && p0.time > 0 ? p0.time : Math.floor(nowMs / 1000);
    const startSec = snapSec(rawStartSec);
    const minSpan = minPositionSetupSpanSec(meta.barSec);
    const p1 = points[1];
    const snappedP1Sec = p1 && Number.isFinite(p1.time) ? snapSec(p1.time) : 0;
    const fallbackSpan = Math.max(minSpan, meta.defaultSpanSec);
    const endSec =
      snappedP1Sec > startSec
        ? Math.max(startSec + minSpan, snappedP1Sec)
        : startSec + (meta.barSec ? snapTimeSecToBarOpen(fallbackSpan, meta.barSec) || minSpan : fallbackSpan);

    const profitTicks = Number(properties?.profitLevel);
    const stopTicks = Number(properties?.stopLevel);

    let targetPrice: number;
    if (rr?.targetPrice !== undefined && Number.isFinite(rr.targetPrice) && rr.targetPrice > 0) {
      targetPrice = rr.targetPrice;
    } else if (Number.isFinite(profitTicks) && profitTicks > 0) {
      targetPrice = isLong
        ? entryPrice + profitTicks * tickSize
        : entryPrice - profitTicks * tickSize;
    } else {
      targetPrice = isLong ? entryPrice * 1.04 : entryPrice * 0.96;
    }

    let stopPrice: number;
    if (rr?.stopPrice !== undefined && Number.isFinite(rr.stopPrice) && rr.stopPrice > 0) {
      stopPrice = rr.stopPrice;
    } else if (Number.isFinite(stopTicks) && stopTicks > 0) {
      stopPrice = isLong ? entryPrice - stopTicks * tickSize : entryPrice + stopTicks * tickSize;
    } else {
      stopPrice = isLong ? entryPrice * 0.98 : entryPrice * 1.02;
    }

    return {
      ...base,
      type: "position_setup",
      startTimeMs: Math.round(startSec * 1000),
      endTimeMs: Math.round(endSec * 1000),
      entryPrice,
      targetPrice,
      stopPrice,
    };
  }

  // Two-point tools: trend_line, rectangle, fib_retracement, price_range
  if (points.length < 2) return null;
  const p1 = points[1];
  if (!p1 || !Number.isFinite(p1.price) || !Number.isFinite(p0.time) || !Number.isFinite(p1.time)) {
    return null;
  }

  return {
    ...base,
    type: kind,
    startTimeMs: Math.round(snapSec(p0.time) * 1000),
    startPrice: p0.price,
    endTimeMs: Math.round(snapSec(p1.time) * 1000),
    endPrice: p1.price,
  };
}
