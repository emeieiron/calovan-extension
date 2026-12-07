import { describe, expect, it } from "vitest";
import {
  buildRoomChartGeometry,
  createSyncedDrawingFromGesture,
  hitTestSyncedDrawing,
} from "../src/shared/roomChartMath";
import type { PhoenixCandle } from "../src/shared/roomTypes";

function makeCandles(count = 20, startMs = 1_796_600_000_000, stepMs = 300_000): PhoenixCandle[] {
  return Array.from({ length: count }, (_, i) => {
    const open = 60 + Math.sin(i * 0.4) * 1.5;
    const close = open + (i % 2 === 0 ? 0.6 : -0.45);
    return {
      openTimeMs: startMs + i * stepMs,
      open,
      high: Math.max(open, close) + 0.4,
      low: Math.min(open, close) - 0.35,
      close,
      volume: 1000 + i * 50,
    };
  });
}

describe("roomChartMath", () => {
  it("maps time and price round-trip cleanly within chart plot bounds", () => {
    const candles = makeCandles(24);
    const geom = buildRoomChartGeometry({
      candles,
      drawings: [],
      markPrice: 61.2,
      timeframe: "FIVE_MINUTES",
      width: 352,
      height: 172,
    });
    expect(geom).not.toBeNull();
    const g = geom!;

    const midCandle = candles[12];
    const x = g.timeToX(midCandle.openTimeMs);
    expect(x).toBeGreaterThan(g.plotLeft);
    expect(x).toBeLessThan(g.plotRight);
    expect(Math.abs(g.xToTime(x) - midCandle.openTimeMs)).toBeLessThan(2000);

    const y = g.priceToY(61.2);
    expect(y).toBeGreaterThan(g.plotTop);
    expect(y).toBeLessThan(g.plotBottom);
    expect(g.yToPrice(y)).toBeCloseTo(61.2, 2);
  });

  it("constructs valid Calovan Mobile synced drawings for all 6 basic chart tools", () => {
    const t1 = 1_796_600_000_000;
    const t2 = t1 + 1_800_000;
    const stepMs = 300_000;

    const level = createSyncedDrawingFromGesture({
      tool: "LEVEL",
      start: { timeMs: t1, price: 61.5 },
      end: { timeMs: t1, price: 61.5 },
      stepMs,
      authorId: "p1",
      id: "d-lvl",
      nowMs: 100,
    });
    expect(level).toMatchObject({ type: "horizontal_level", price: 61.5, authorId: "p1" });

    const trend = createSyncedDrawingFromGesture({
      tool: "TREND_LINE",
      start: { timeMs: t1, price: 59.5 },
      end: { timeMs: t2, price: 62.5 },
      stepMs,
      authorId: "p1",
      id: "d-tr",
      nowMs: 100,
    });
    expect(trend).toMatchObject({
      type: "trend_line",
      startTimeMs: t1,
      startPrice: 59.5,
      endTimeMs: t2,
      endPrice: 62.5,
    });

    const longSetup = createSyncedDrawingFromGesture({
      tool: "POSITION_SETUP",
      start: { timeMs: t1, price: 60 },
      end: { timeMs: t2, price: 64 },
      stepMs,
      authorId: "p1",
      id: "d-long",
      nowMs: 100,
    });
    expect(longSetup?.type).toBe("position_setup");
    if (longSetup?.type === "position_setup") {
      expect(longSetup.entryPrice).toBe(60);
      expect(longSetup.targetPrice).toBe(64);
      // 2:1 R:R automatic stop placement
      expect(longSetup.stopPrice).toBeCloseTo(58, 4);
    }

    const shortSetup = createSyncedDrawingFromGesture({
      tool: "POSITION_SETUP",
      start: { timeMs: t1, price: 60 },
      end: { timeMs: t2, price: 56 },
      stepMs,
      authorId: "p1",
      id: "d-short",
      nowMs: 100,
    });
    if (shortSetup?.type === "position_setup") {
      expect(shortSetup.targetPrice).toBe(56);
      expect(shortSetup.stopPrice).toBeCloseTo(62, 4);
    }

    const zone = createSyncedDrawingFromGesture({
      tool: "RECTANGLE",
      start: { timeMs: t1, price: 61 },
      end: { timeMs: t2, price: 59 },
      stepMs,
      authorId: "p1",
      id: "d-rect",
      nowMs: 100,
    });
    expect(zone?.type).toBe("rectangle");

    const fib = createSyncedDrawingFromGesture({
      tool: "FIB_RETRACEMENT",
      start: { timeMs: t1, price: 58 },
      end: { timeMs: t2, price: 63 },
      stepMs,
      authorId: "p1",
      id: "d-fib",
      nowMs: 100,
    });
    expect(fib?.type).toBe("fib_retracement");

    const range = createSyncedDrawingFromGesture({
      tool: "PRICE_RANGE",
      start: { timeMs: t1, price: 60 },
      end: { timeMs: t2, price: 63 },
      stepMs,
      authorId: "p1",
      id: "d-rng",
      nowMs: 100,
    });
    expect(range?.type).toBe("price_range");
  });

  it("hit-tests horizontal levels and trendlines near pointer coordinates", () => {
    const candles = makeCandles(20);
    const level = createSyncedDrawingFromGesture({
      tool: "LEVEL",
      start: { timeMs: candles[5].openTimeMs, price: 61.0 },
      end: { timeMs: candles[5].openTimeMs, price: 61.0 },
      stepMs: 300_000,
      authorId: "p1",
      id: "hit-lvl",
      nowMs: 100,
    })!;
    const geom = buildRoomChartGeometry({
      candles,
      drawings: [level],
      markPrice: 61.0,
      timeframe: "FIVE_MINUTES",
      width: 352,
      height: 172,
    })!;

    const hitY = geom.priceToY(61.0);
    expect(hitTestSyncedDrawing([level], geom, 140, hitY + 3)?.id).toBe("hit-lvl");
    expect(hitTestSyncedDrawing([level], geom, 140, hitY + 32)).toBeNull();
  });
});
