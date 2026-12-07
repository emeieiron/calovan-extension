import { describe, expect, it } from "vitest";
import {
  calovanDrawingToTvSpec,
  calovanTimeframeToTvResolution,
  computeJumpRangeForTime,
  computeResponsiveVisibleRange,
  computeTvOffscreenDrawings,
  drawingGeometrySignature,
  getDrawingBadgeAnchor,
  inferFallbackTickSize,
  minPositionSetupSpanSec,
  shouldSyncVisibleRange,
  snapTimeMsToCandleOpen,
  snapTimeSecToBarOpen,
  tvResolutionToCalovanTimeframe,
  tvShapeToCalovanDrawing,
  visibleRangeToRoomViewport,
} from "../src/content/tradingViewMapper";
import type { SyncedChartDrawing } from "../src/shared/roomTypes";

describe("tradingViewMapper", () => {
  it("maps Calovan timeframes and TradingView resolutions bidirectionally", () => {
    expect(calovanTimeframeToTvResolution("ONE_MINUTE")).toBe("1");
    expect(calovanTimeframeToTvResolution("FIFTEEN_MINUTES")).toBe("15");
    expect(calovanTimeframeToTvResolution("ONE_HOUR")).toBe("60");
    expect(calovanTimeframeToTvResolution("FOUR_HOURS")).toBe("240");
    expect(calovanTimeframeToTvResolution("ONE_DAY")).toBe("1D");

    expect(tvResolutionToCalovanTimeframe("1")).toBe("ONE_MINUTE");
    expect(tvResolutionToCalovanTimeframe("5")).toBe("FIVE_MINUTES");
    expect(tvResolutionToCalovanTimeframe("60")).toBe("ONE_HOUR");
    expect(tvResolutionToCalovanTimeframe("240")).toBe("FOUR_HOURS");
    expect(tvResolutionToCalovanTimeframe("D")).toBe("ONE_DAY");
    expect(tvResolutionToCalovanTimeframe("1D")).toBe("ONE_DAY");
  });

  it("round-trips Long and Short position setups using ticks and direct prices", () => {
    const longSetup: SyncedChartDrawing = {
      type: "position_setup",
      id: "setup-1",
      startTimeMs: 1_765_000_000_000,
      endTimeMs: 1_765_003_600_000,
      entryPrice: 60.0,
      targetPrice: 66.0,
      stopPrice: 57.0,
      authorId: "alice",
      updatedAtMs: 1_765_000_000_000,
      revision: 1,
    };

    const tvSpec = calovanDrawingToTvSpec(longSetup, {
      tickSize: 0.01,
      anchorTimeSec: 1_765_000_000,
      canEdit: true,
      authorLabel: "Alice",
    });

    expect(tvSpec.shape).toBe("long_position");
    expect(tvSpec.overrides.profitLevel).toBe(600);
    expect(tvSpec.overrides.stopLevel).toBe(300);
    expect(tvSpec.disableSave).toBe(true);
    expect(tvSpec.disableUndo).toBe(true);
    expect(tvSpec.lock).toBe(false);

    // Reverse conversion via tick properties
    const roundTripped = tvShapeToCalovanDrawing(
      "LineToolRiskRewardLong",
      tvSpec.points,
      tvSpec.overrides,
      {
        id: "setup-1",
        authorId: "alice",
        revision: 2,
        tickSize: 0.01,
        defaultSpanSec: 3600,
      },
    );
    expect(roundTripped?.type).toBe("position_setup");
    if (roundTripped?.type === "position_setup") {
      expect(roundTripped.entryPrice).toBeCloseTo(60, 4);
      expect(roundTripped.targetPrice).toBeCloseTo(66, 4);
      expect(roundTripped.stopPrice).toBeCloseTo(57, 4);
      expect(roundTripped.startTimeMs).toBe(1_765_000_000_000);
      expect(roundTripped.endTimeMs).toBe(1_765_003_600_000);
    }

    // Reverse conversion for Short setup via direct internal child properties
    const shortDrawing = tvShapeToCalovanDrawing(
      "LineToolRiskRewardShort",
      [{ time: 1_765_000_000, price: 100 }],
      {},
      {
        id: "setup-2",
        authorId: "bob",
        revision: 1,
        tickSize: 0.01,
        defaultSpanSec: 1800,
        riskRewardPrices: { entryPrice: 100, targetPrice: 92, stopPrice: 104 },
      },
    );
    expect(shortDrawing?.type).toBe("position_setup");
    if (shortDrawing?.type === "position_setup") {
      expect(shortDrawing.entryPrice).toBe(100);
      expect(shortDrawing.targetPrice).toBe(92);
      expect(shortDrawing.stopPrice).toBe(104);
      expect(shortDrawing.endTimeMs).toBe(1_765_001_800_000);
    }
  });

  it("maps horizontal levels, trendlines, rectangles, fibs, and price ranges with lock flags", () => {
    const drawings: SyncedChartDrawing[] = [
      {
        type: "horizontal_level",
        id: "h1",
        price: 61.25,
        authorId: "alice",
        updatedAtMs: 1,
        revision: 1,
      },
      {
        type: "trend_line",
        id: "t1",
        startTimeMs: 1_765_000_000_000,
        startPrice: 58,
        endTimeMs: 1_765_003_600_000,
        endPrice: 63,
        authorId: "alice",
        updatedAtMs: 1,
        revision: 1,
      },
      {
        type: "rectangle",
        id: "r1",
        startTimeMs: 1_765_000_000_000,
        startPrice: 59,
        endTimeMs: 1_765_003_600_000,
        endPrice: 61,
        authorId: "alice",
        updatedAtMs: 1,
        revision: 1,
      },
      {
        type: "fib_retracement",
        id: "f1",
        startTimeMs: 1_765_000_000_000,
        startPrice: 55,
        endTimeMs: 1_765_003_600_000,
        endPrice: 65,
        authorId: "alice",
        updatedAtMs: 1,
        revision: 1,
      },
      {
        type: "price_range",
        id: "p1",
        startTimeMs: 1_765_000_000_000,
        startPrice: 60,
        endTimeMs: 1_765_003_600_000,
        endPrice: 64,
        authorId: "alice",
        updatedAtMs: 1,
        revision: 1,
      },
    ];

    for (const d of drawings) {
      const spec = calovanDrawingToTvSpec(d, {
        tickSize: 0.01,
        anchorTimeSec: 1_765_000_000,
        canEdit: false,
      });
      expect(spec.lock).toBe(true);
      expect(spec.disableSelection).toBe(true);
      expect(spec.disableSave).toBe(true);

      const back = tvShapeToCalovanDrawing(spec.shape, spec.points, spec.overrides, {
        id: d.id,
        authorId: d.authorId,
        revision: d.revision,
        tickSize: 0.01,
        defaultSpanSec: 3600,
      });
      expect(back).not.toBeNull();
      expect(back?.type).toBe(d.type);
      expect(drawingGeometrySignature(back!)).toBe(drawingGeometrySignature(d));
    }
  });

  it("translates visible chart ranges responsively across mobile, split-screen, laptop, and ultrawide", () => {
    const rightSec = 1_765_050_000;
    const fiveMinSec = 300;

    // 1. Presenter on ultrawide shows 240 candles -> convert to domain-space RoomViewport
    const ultrawideViewport = visibleRangeToRoomViewport(
      { from: rightSec - 240 * fiveMinSec, to: rightSec },
      "5",
      1_765_050_000_000,
    );
    expect(ultrawideViewport).toEqual({
      timeframe: "FIVE_MINUTES",
      rightTimeMs: rightSec * 1000,
      visibleCandles: 240,
      updatedAtMs: 1_765_050_000_000,
    });

    // Narrow split-screen / side-panel open (450px pane): clamps to readable 100 candles (4.5px pitch)
    const narrowRange = computeResponsiveVisibleRange(ultrawideViewport!, 450);
    expect(narrowRange).toEqual({
      from: rightSec - 100 * fiveMinSec,
      to: rightSec,
    });

    // Standard laptop (900px pane): 200 readable candles max, still anchored at rightSec
    const laptopRange = computeResponsiveVisibleRange(ultrawideViewport!, 900);
    expect(laptopRange).toEqual({
      from: rightSec - 200 * fiveMinSec,
      to: rightSec,
    });

    // 2. Mobile presenter shows 30 candles -> ultrawide desktop viewer (1820px pane) expands to >=70 candles so bars stay crisp
    const mobileViewport = {
      timeframe: "FIVE_MINUTES" as const,
      rightTimeMs: rightSec * 1000,
      visibleCandles: 30,
      updatedAtMs: 1_765_050_000_000,
    };
    const wideFromMobile = computeResponsiveVisibleRange(mobileViewport, 1820);
    expect(wideFromMobile).toEqual({
      from: rightSec - 70 * fiveMinSec,
      to: rightSec,
    });

    // 3. Deadband check ignores tiny 1-candle rounding drift, triggers on real pan or zoom
    expect(
      shouldSyncVisibleRange(
        { from: rightSec - 101 * fiveMinSec, to: rightSec - 100 },
        narrowRange!,
        "FIVE_MINUTES",
      ),
    ).toBe(false);
    expect(
      shouldSyncVisibleRange(
        { from: rightSec - 100 * fiveMinSec, to: rightSec - 4 * fiveMinSec },
        narrowRange!,
        "FIVE_MINUTES",
      ),
    ).toBe(true);
  });

  it("snaps drawing timestamps to UTC candle-open boundaries across timeframes", () => {
    // 5m (300s) mid-candle timestamps snap cleanly to nearest bar open
    expect(snapTimeSecToBarOpen(1_765_000_040, 300)).toBe(1_764_999_900);
    expect(snapTimeSecToBarOpen(1_765_000_120, 300)).toBe(1_765_000_200);
    // 1H (3600s)
    expect(snapTimeMsToCandleOpen(1_765_000_800_000 + 1_200_000, 3_600_000)).toBe(1_765_000_800_000);
    // Calendar timeframes (> 1D) stay untouched to preserve Monday/month anchors
    expect(snapTimeMsToCandleOpen(1_765_012_345_000, 604_800_000)).toBe(1_765_012_345_000);

    // Trendline emitted from TV with barSec snaps endpoints to exact 1H bar opens
    const snappedTrend = tvShapeToCalovanDrawing(
      "LineToolTrendLine",
      [
        { time: 1_765_000_800 + 700, price: 60 },
        { time: 1_765_008_000 - 500, price: 65 },
      ],
      {},
      {
        id: "t-snap",
        authorId: "alice",
        revision: 1,
        tickSize: 0.01,
        defaultSpanSec: 3600 * 14,
        barSec: 3600,
      },
    );
    expect(snappedTrend?.type).toBe("trend_line");
    if (snappedTrend?.type === "trend_line") {
      expect(snappedTrend.startTimeMs).toBe(1_765_000_800_000);
      expect(snappedTrend.endTimeMs).toBe(1_765_008_000_000);
    }
  });

  it("preserves sub-cent precision and timeframe-scaled position_setup spans", () => {
    expect(inferFallbackTickSize(92_000)).toBe(0.1);
    expect(inferFallbackTickSize(62.5)).toBeCloseTo(0.001, 9);
    expect(inferFallbackTickSize(0.0000125)).toBeCloseTo(1e-9, 14);

    // Sub-cent drawings must not collide in geometry signatures
    const bonkA: SyncedChartDrawing = {
      type: "horizontal_level",
      id: "bonk-1",
      price: 0.0000123,
      authorId: "alice",
      updatedAtMs: 1,
      revision: 1,
    };
    const bonkB: SyncedChartDrawing = { ...bonkA, price: 0.0000128 };
    expect(drawingGeometrySignature(bonkA)).not.toBe(drawingGeometrySignature(bonkB));

    // Sub-cent position_setup round-trips accurately with dynamic fallback tick size
    const bonkSetup: SyncedChartDrawing = {
      type: "position_setup",
      id: "bonk-setup",
      startTimeMs: 1_765_000_800_000,
      endTimeMs: 1_765_000_860_000, // only 60s span from mobile on a 4H chart
      entryPrice: 0.000012,
      targetPrice: 0.0000144,
      stopPrice: 0.0000112,
      authorId: "alice",
      updatedAtMs: 1,
      revision: 1,
    };
    const spec = calovanDrawingToTvSpec(bonkSetup, {
      tickSize: 0, // triggers dynamic fallback
      anchorTimeSec: 1_765_000_800,
      canEdit: true,
      barSec: 14_400, // 4H chart
    });
    expect(spec.shape).toBe("long_position");
    // Minimum visual width expands to 3 * 4H = 12H (43,200s) instead of 60s sliver
    expect(minPositionSetupSpanSec(14_400)).toBe(43_200);
    expect(spec.points[1].time - spec.points[0].time).toBeGreaterThanOrEqual(43_200);

    const roundTripped = tvShapeToCalovanDrawing(spec.shape, spec.points, spec.overrides, {
      id: "bonk-setup",
      authorId: "alice",
      revision: 2,
      tickSize: 0,
      defaultSpanSec: 14_400 * 14,
      barSec: 14_400,
    });
    expect(roundTripped?.type).toBe("position_setup");
    if (roundTripped?.type === "position_setup") {
      expect(roundTripped.targetPrice).toBeCloseTo(0.0000144, 9);
      expect(roundTripped.stopPrice).toBeCloseTo(0.0000112, 9);
    }
  });

  it("computes horizontal/vertical off-screen drawing summaries, jump ranges, and lock badge anchors", () => {
    const drawings: SyncedChartDrawing[] = [
      {
        type: "position_setup",
        id: "left-1",
        startTimeMs: 1_000_000,
        endTimeMs: 1_600_000,
        entryPrice: 60,
        targetPrice: 65,
        stopPrice: 58,
        authorId: "alice",
        updatedAtMs: 1,
        revision: 1,
      },
      {
        type: "trend_line",
        id: "right-1",
        startTimeMs: 5_000_000,
        startPrice: 61,
        endTimeMs: 5_600_000,
        endPrice: 64,
        authorId: "bob",
        updatedAtMs: 1,
        revision: 1,
      },
      {
        type: "horizontal_level",
        id: "above-lvl",
        price: 74.5,
        authorId: "bob",
        updatedAtMs: 1,
        revision: 1,
      },
      {
        type: "horizontal_level",
        id: "below-lvl",
        price: 51.25,
        authorId: "bob",
        updatedAtMs: 1,
        revision: 1,
      },
    ];

    const summary = computeTvOffscreenDrawings(drawings, {
      fromSec: 2_000,
      toSec: 4_000,
      minPrice: 55,
      maxPrice: 70,
    });
    expect(summary.leftCount).toBe(1);
    expect(summary.rightCount).toBe(1);
    expect(summary.nearestLeftTimeSec).toBe(1_300);
    expect(summary.nearestRightTimeSec).toBe(5_300);
    expect(summary.abovePrice).toBe(74.5);
    expect(summary.belowPrice).toBe(51.25);

    const jumped = computeJumpRangeForTime({ from: 2_000, to: 4_000 }, 5_300, 300);
    expect(jumped).toEqual({ from: 3_500, to: 7_100 });

    const anchor = getDrawingBadgeAnchor(drawings[0], 3_000);
    expect(anchor).toEqual({ timeSec: 1_300, price: 65 });
  });
});
