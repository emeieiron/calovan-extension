import { describe, expect, it } from "vitest";
import {
  calovanDrawingToTvSpec,
  calovanTimeframeToTvResolution,
  computeResponsiveVisibleRange,
  drawingGeometrySignature,
  shouldSyncVisibleRange,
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
});
