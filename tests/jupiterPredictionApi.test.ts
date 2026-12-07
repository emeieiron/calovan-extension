import { describe, expect, it } from "vitest";
import {
  normalizeJupiterMicroUsd,
  parseJupiter5mRounds,
  parseJupiterEvents,
  type RawJupiterEvent,
} from "../src/venues/jupiter/jupiterPredictionApi";
import { DEFAULT_PERP_VENUE_ID, getPerpVenue, PERP_VENUES } from "../src/venues/perpsRegistry";

describe("perpsRegistry", () => {
  it("defaults strictly to Phoenix and exposes an extensible perp venue list without Jupiter", () => {
    expect(DEFAULT_PERP_VENUE_ID).toBe("phoenix");
    expect(getPerpVenue(DEFAULT_PERP_VENUE_ID).shortLabel).toBe("Phoenix");
    expect(PERP_VENUES.every((v) => !v.fullLabel.toLowerCase().includes("jupiter"))).toBe(true);
  });
});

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

describe("jupiterPredictionApi (real-world events: news, world, sports, macro)", () => {
  it("excludes 5m/15m rounds, ranks liquid two-sided outcomes first, and separates binary vs multi-outcome", () => {
    const now = 1796636800;
    const raw: RawJupiterEvent[] = [
      // 5m round -> must be excluded from real-world event feed
      {
        eventId: "POLY-SOL-5M",
        category: "crypto",
        tags: ["crypto", "5m"],
        metadata: { slug: "sol-updown-5m-123", title: "Solana Up or Down" },
        markets: [
          { marketId: "M1", status: "open", title: "Up", closeTime: now + 200, pricing: { buyYesPriceUsd: 500000 } },
        ],
      },
      // Empty markets stub -> excluded
      {
        eventId: "POLY-EMPTY",
        category: "sports",
        metadata: { slug: "empty-more-markets", title: "More Markets" },
        markets: [],
      },
      // Multi-outcome sports event with illiquid zero-volume props mixed in
      {
        eventId: "POLY-UCL",
        category: "sports",
        subcategory: "ucl",
        volumeUsd: "153293000000",
        metadata: {
          slug: "ucl-fcb-mnc",
          title: "FC Barcelona vs. Manchester City FC",
          imageUrl: "https://example.com/ucl.png",
          closeTime: "2026-12-08T20:00:00Z",
        },
        markets: [
          // Zero-vol 99c stub should rank behind liquid main lines
          {
            marketId: "PROP-1",
            status: "open",
            title: "Goalscorer: Doku",
            closeTime: now + 86400,
            pricing: { buyYesPriceUsd: 990000, buyNoPriceUsd: 1000000, volume: 0 },
          },
          {
            marketId: "MAIN-DRAW",
            status: "open",
            title: "Draw",
            closeTime: now + 86400,
            pricing: { buyYesPriceUsd: 220000, buyNoPriceUsd: 790000, volume: 39587 },
          },
          {
            marketId: "MAIN-BARCA",
            status: "open",
            title: "FC Barcelona",
            closeTime: now + 86400,
            pricing: { buyYesPriceUsd: 500000, buyNoPriceUsd: 510000, volume: 91230 },
          },
          // Duplicate team name sub-prop with lower volume -> deduplicated
          {
            marketId: "SUB-BARCA",
            status: "open",
            title: "FC Barcelona",
            closeTime: now + 86400,
            pricing: { buyYesPriceUsd: 60000, buyNoPriceUsd: 940000, volume: 5000 },
          },
        ],
      },
      // Binary world politics event
      {
        eventId: "POLY-WORLD",
        category: "politics",
        volumeUsd: "782761000000",
        metadata: {
          slug: "ceasefire-2026",
          title: "Ceasefire announced before year end?",
          closeTime: "2026-12-31T23:59:00Z",
        },
        markets: [
          {
            marketId: "W-1",
            status: "open",
            title: "Ceasefire announced before year end?",
            closeTime: now + 86400 * 20,
            pricing: { buyYesPriceUsd: 330000, buyNoPriceUsd: 680000, volume: 208001 },
          },
        ],
      },
    ];

    const parsed = parseJupiterEvents(raw, now);
    expect(parsed).toHaveLength(2);

    const sports = parsed[0];
    expect(sports.eventId).toBe("POLY-UCL");
    expect(sports.isBinary).toBe(false);
    expect(sports.markets[0].marketId).toBe("MAIN-BARCA");
    expect(sports.markets[0].yesPriceUsd).toBeCloseTo(0.5, 4);
    expect(sports.markets[0].noPriceUsd).toBeCloseTo(0.51, 4);
    expect(sports.markets[1].marketId).toBe("MAIN-DRAW");
    expect(sports.markets.map((m) => m.title)).toEqual(["FC Barcelona", "Draw", "Goalscorer: Doku"]);
    expect(sports.jupiterUrl).toBe("https://jup.ag/prediction/ucl-fcb-mnc");

    const world = parsed[1];
    expect(world.eventId).toBe("POLY-WORLD");
    expect(world.isBinary).toBe(true);
    expect(world.markets[0].yesMultiplier).toBeCloseTo(1 / 0.33, 2);
    expect(world.markets[0].noMultiplier).toBeCloseTo(1 / 0.68, 2);
  });
});
