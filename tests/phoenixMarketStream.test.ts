import { describe, expect, it } from "vitest";
import {
  mergePhoenixCandle,
  parsePhoenixL2Book,
  parsePhoenixMarketStats,
} from "../src/venues/phoenix/phoenixMarketStream";
import type { PhoenixCandle } from "../src/shared/roomTypes";

describe("phoenixMarketStream parsers", () => {
  it("parses live Phoenix marketStats payloads including 24h change and funding", () => {
    const parsed = parsePhoenixMarketStats(
      {
        channel: "marketStats",
        symbol: "SOL",
        timestamp: 1796606926,
        openInterest: 31015.09,
        markPrice: 60.58,
        oraclePrice: 60.57,
        prevDayMarkPrice: 58.03,
        dayVolumeUsd: 5514533.06,
        currentFundingRate: 0.001241,
      },
      "SOL",
    );

    expect(parsed).not.toBeNull();
    expect(parsed?.symbol).toBe("SOL");
    expect(parsed?.markPrice).toBe(60.58);
    expect(parsed?.change24hPercent).toBeCloseTo(((60.58 - 58.03) / 58.03) * 100, 3);
    expect(parsed?.fundingRate1hPercent).toBeCloseTo(0.001241, 6);
    expect(parsed?.dayVolumeUsd).toBeCloseTo(5514533.06, 2);
  });

  it("parses live Phoenix l2Book payloads and computes BBO, mid, and spread bps", () => {
    const book = parsePhoenixL2Book(
      {
        channel: "l2Book",
        coin: "SOL",
        timestamp: 1796606925,
        bids: [
          [60.57, 144.13],
          [60.56, 575.27],
        ],
        asks: [
          [60.59, 210.5],
          [60.61, 412.0],
        ],
      },
      "SOL",
    );

    expect(book).not.toBeNull();
    expect(book?.bestBid).toBe(60.57);
    expect(book?.bestAsk).toBe(60.59);
    expect(book?.midPrice).toBeCloseTo(60.58, 4);
    expect(book?.spreadBps).toBeCloseTo(((60.59 - 60.57) / 60.58) * 10_000, 2);
    expect(book?.bids).toHaveLength(2);
    expect(book?.asks).toHaveLength(2);
  });

  it("merges partial live candles in-place and caps bar history", () => {
    const initial: PhoenixCandle[] = [
      { openTimeMs: 1000, open: 60, high: 61, low: 59, close: 60.5, volume: 10 },
      { openTimeMs: 2000, open: 60.5, high: 61, low: 60, close: 60.8, volume: 12 },
    ];

    const updated = mergePhoenixCandle(initial, {
      openTimeMs: 2000,
      open: 60.5,
      high: 61.4,
      low: 60,
      close: 61.2,
      volume: 18,
    });
    expect(updated).toHaveLength(2);
    expect(updated[1].close).toBe(61.2);

    const appended = mergePhoenixCandle(
      updated,
      { openTimeMs: 3000, open: 61.2, high: 61.5, low: 61.0, close: 61.4, volume: 5 },
      2,
    );
    expect(appended).toHaveLength(2);
    expect(appended[0].openTimeMs).toBe(2000);
    expect(appended[1].openTimeMs).toBe(3000);
  });
});
