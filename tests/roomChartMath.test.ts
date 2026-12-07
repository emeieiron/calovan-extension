import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildRoomChartGeometry,
  createSyncedDrawingFromGesture,
  hitTestSyncedDrawing,
  moveSyncedDrawing,
} from "../src/shared/roomChartMath";
import type { PhoenixCandle } from "../src/shared/roomTypes";
import {
  mergeKLineBars,
  resolveChartPricePrecision,
  toKLinePeriod,
} from "../src/ui/KLineCandlestickCanvas";
import { fetchPhoenixCandles } from "../src/venues/phoenix/phoenixApi";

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

  it("moves and resizes synced drawings cleanly while bumping revision on commit", () => {
    const t1 = 1_796_600_000_000;
    const t2 = t1 + 1_800_000;
    const level = createSyncedDrawingFromGesture({
      tool: "LEVEL",
      start: { timeMs: t1, price: 60.0 },
      end: { timeMs: t1, price: 60.0 },
      stepMs: 300_000,
      authorId: "p1",
      id: "lvl-move",
      nowMs: 100,
    })!;
    const movedLevel = moveSyncedDrawing({
      origin: level,
      handle: "body",
      anchor: { timeMs: t1, price: 60.0 },
      current: { timeMs: t1 + 600_000, price: 61.25 },
      nowMs: 200,
      bumpRevision: true,
    });
    expect(movedLevel).toMatchObject({ type: "horizontal_level", price: 61.25, revision: 2 });

    const trend = createSyncedDrawingFromGesture({
      tool: "TREND_LINE",
      start: { timeMs: t1, price: 59.0 },
      end: { timeMs: t2, price: 62.0 },
      stepMs: 300_000,
      authorId: "p1",
      id: "tr-move",
      nowMs: 100,
    })!;
    const resizedEnd = moveSyncedDrawing({
      origin: trend,
      handle: "end",
      anchor: { timeMs: t2, price: 62.0 },
      current: { timeMs: t2 + 300_000, price: 63.5 },
      nowMs: 200,
      bumpRevision: true,
    });
    expect(resizedEnd).toMatchObject({
      type: "trend_line",
      startTimeMs: t1,
      startPrice: 59.0,
      endTimeMs: t2 + 300_000,
      endPrice: 63.5,
      revision: 2,
    });

    const setup = createSyncedDrawingFromGesture({
      tool: "POSITION_SETUP",
      start: { timeMs: t1, price: 60.0 },
      end: { timeMs: t2, price: 64.0 },
      stepMs: 300_000,
      authorId: "p1",
      id: "pos-move",
      nowMs: 100,
    })!;
    const movedTarget = moveSyncedDrawing({
      origin: setup,
      handle: "target",
      anchor: { timeMs: t1, price: 64.0 },
      current: { timeMs: t1, price: 66.0 },
      nowMs: 200,
      bumpRevision: true,
    });
    expect(movedTarget).toMatchObject({
      type: "position_setup",
      entryPrice: 60.0,
      targetPrice: 66.0,
      stopPrice: 58.0,
      revision: 2,
    });
  });
});

describe("KLineChart integration helpers & historical pagination", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("maps ChartTimeframe to KLineChart Period and resolves sensible price precisions", () => {
    expect(toKLinePeriod("ONE_MINUTE")).toEqual({ type: "minute", span: 1 });
    expect(toKLinePeriod("FIVE_MINUTES")).toEqual({ type: "minute", span: 5 });
    expect(toKLinePeriod("FIFTEEN_MINUTES")).toEqual({ type: "minute", span: 15 });
    expect(toKLinePeriod("ONE_HOUR")).toEqual({ type: "hour", span: 1 });
    expect(toKLinePeriod("FOUR_HOURS")).toEqual({ type: "hour", span: 4 });
    expect(toKLinePeriod("ONE_DAY")).toEqual({ type: "day", span: 1 });

    expect(resolveChartPricePrecision("BTC", 94210)).toBe(1);
    expect(resolveChartPricePrecision("SOL", 59.81)).toBe(3);
    expect(resolveChartPricePrecision("DOGE", 0.142)).toBe(4);
    expect(resolveChartPricePrecision("BTC", 0)).toBe(1);
  });

  it("merges and deduplicates Phoenix candles into ascending KLineData bars", () => {
    const older = makeCandles(5, 1_796_600_000_000, 300_000);
    const newer = makeCandles(5, 1_796_600_900_000, 300_000); // overlaps 2 bars
    const merged = mergeKLineBars(older, newer);
    expect(merged).toHaveLength(8);
    for (let i = 1; i < merged.length; i++) {
      expect(merged[i].timestamp).toBeGreaterThan(merged[i - 1].timestamp);
    }
  });

  it("queries Phoenix /v1/candles_v2 with historical toMs cursor and includePartial=false for scrollback", async () => {
    const targetToMs = 1_796_640_000_000;
    const spy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          bars: [
            { time: targetToMs - 600_000, open: 61, high: 62, low: 60.5, close: 61.5, volume: 12 },
            {
              time: targetToMs - 300_000,
              open: 61.5,
              high: 62.2,
              low: 61.1,
              close: 62,
              volume: 18,
            },
            // Duplicate timestamp should be deduplicated
            {
              time: targetToMs - 300_000,
              open: 61.5,
              high: 62.2,
              low: 61.1,
              close: 62.1,
              volume: 19,
            },
          ],
        }),
        { status: 200 },
      ),
    );

    const bars = await fetchPhoenixCandles("SOL", "FIVE_MINUTES", 200, { toMs: targetToMs });
    expect(bars).toHaveLength(2);
    expect(bars[0].openTimeMs).toBe(targetToMs - 600_000);
    expect(bars[1].close).toBe(62.1);

    const calledUrl = new URL(String(spy.mock.calls[0][0]));
    expect(calledUrl.pathname).toBe("/v1/candles_v2/SOL");
    expect(calledUrl.searchParams.get("to")).toBe(String(targetToMs));
    expect(calledUrl.searchParams.get("from")).toBe(String(targetToMs - 300_000 * 200));
    expect(calledUrl.searchParams.get("includePartial")).toBe("false");
  });
});
