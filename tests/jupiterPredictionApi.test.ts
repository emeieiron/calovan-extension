import { describe, expect, it } from "vitest";
import {
  normalizeJupiterMicroUsd,
  parseJupiter5mRounds,
  type RawJupiterEvent,
} from "../src/venues/jupiter/jupiterPredictionApi";

describe("jupiterPredictionApi (5m rounds)", () => {
  it("normalizes both micro-USD integers and decimal USD prices safely", () => {
    expect(normalizeJupiterMicroUsd(390000)).toBeCloseTo(0.39, 4);
    expect(normalizeJupiterMicroUsd("620000")).toBeCloseTo(0.62, 4);
    expect(normalizeJupiterMicroUsd(0.54)).toBeCloseTo(0.54, 4);
    expect(normalizeJupiterMicroUsd(0)).toBe(0);
    expect(normalizeJupiterMicroUsd(null)).toBe(0);
  });

  it("filters strictly to open 5-minute crypto Up/Down rounds and separates Up vs Down marketIds", () => {
    const now = 1796636800;
    const rawEvents: RawJupiterEvent[] = [
      // 15-minute round -> must be excluded
      {
        eventId: "POLY-15M",
        subcategory: "btc",
        tags: ["crypto", "15m"],
        beginAt: String(now - 200),
        volumeUsd: "3348000000",
        metadata: { slug: "btc-updown-15m-1796636600", title: "Bitcoin Up or Down 15m" },
        markets: [
          { marketId: "POLY-15M-0", status: "open", title: "Up", closeTime: now + 700, pricing: { buyYesPriceUsd: 500000 } },
          { marketId: "POLY-15M-1", status: "open", title: "Down", closeTime: now + 700, pricing: { buyYesPriceUsd: 500000 } },
        ],
      },
      // Expired 5m round -> must be excluded
      {
        eventId: "POLY-OLD-5M",
        subcategory: "sol",
        tags: ["crypto", "5m"],
        beginAt: String(now - 350),
        volumeUsd: "500000000",
        metadata: { slug: "sol-updown-5m-old", title: "Solana Up or Down (expired)" },
        markets: [
          { marketId: "POLY-OLD-0", status: "open", title: "Up", closeTime: now - 50, pricing: { buyYesPriceUsd: 1000000 } },
          { marketId: "POLY-OLD-1", status: "open", title: "Down", closeTime: now - 50, pricing: { buyYesPriceUsd: 0 } },
        ],
      },
      // Live SOL 5m round -> included first!
      {
        eventId: "POLY-SOL-5M",
        subcategory: "sol",
        tags: ["crypto", "5m"],
        beginAt: String(now - 100),
        volumeUsd: "4250000000",
        metadata: { slug: "sol-updown-5m-1796636700", title: "Solana Up or Down - 4:45AM-4:50AM ET" },
        markets: [
          { marketId: "POLY-SOL-0", status: "open", title: "Up", closeTime: now + 200, pricing: { buyYesPriceUsd: 540000 } },
          { marketId: "POLY-SOL-1", status: "open", title: "Down", closeTime: now + 200, pricing: { buyYesPriceUsd: 460000 } },
        ],
      },
      // Live BTC 5m round -> included second!
      {
        eventId: "POLY-BTC-5M",
        subcategory: "btc",
        tags: ["crypto", "5m"],
        beginAt: String(now - 100),
        volumeUsd: "9100000000",
        metadata: { slug: "btc-updown-5m-1796636700", title: "Bitcoin Up or Down - 4:45AM-4:50AM ET" },
        markets: [
          { marketId: "POLY-BTC-0", status: "open", title: "Up", closeTime: now + 200, pricing: { buyYesPriceUsd: 390000 } },
          { marketId: "POLY-BTC-1", status: "open", title: "Down", closeTime: now + 200, pricing: { buyYesPriceUsd: 620000 } },
        ],
      },
    ];

    const rounds = parseJupiter5mRounds(rawEvents, now);
    expect(rounds).toHaveLength(2);
    expect(rounds[0].symbol).toBe("SOL");
    expect(rounds[0].upMarketId).toBe("POLY-SOL-0");
    expect(rounds[0].downMarketId).toBe("POLY-SOL-1");
    expect(rounds[0].upPriceUsd).toBeCloseTo(0.54, 4);
    expect(rounds[0].downPriceUsd).toBeCloseTo(0.46, 4);
    expect(rounds[0].upMultiplier).toBeCloseTo(1 / 0.54, 2);
    expect(rounds[0].volumeUsd).toBeCloseTo(4250, 1);
    expect(rounds[0].jupiterUrl).toBe("https://jup.ag/prediction/sol-updown-5m-1796636700");

    expect(rounds[1].symbol).toBe("BTC");
    expect(rounds[1].upPriceUsd).toBeCloseTo(0.39, 4);
    expect(rounds[1].downPriceUsd).toBeCloseTo(0.62, 4);
  });
});
