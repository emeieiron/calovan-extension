import { describe, expect, it } from "vitest";
import {
  buildRoom5mTally,
  encodeRoom5mMarketTag,
  parseRoom5mCallout,
} from "../src/shared/room5mSocial";
import type { RoomTradeCallout } from "../src/shared/roomTypes";

function makeCallout(overrides: Partial<RoomTradeCallout> = {}): RoomTradeCallout {
  return {
    id: "c1",
    participantId: "p1",
    avatarSeed: 1,
    action: "opened",
    isLong: true,
    price: 0.54,
    marketSymbol: "SOL 5m",
    createdAtMs: 1_700_000_120_000,
    ...overrides,
  };
}

describe("room5mSocial", () => {
  it("parses Jupiter 5m callouts cleanly and ignores regular perp callouts", () => {
    expect(encodeRoom5mMarketTag("SOL-PERP")).toBe("SOL 5m");

    const parsedSpace = parseRoom5mCallout(makeCallout({ marketSymbol: "SOL 5m", price: 0.54 }));
    expect(parsedSpace).toMatchObject({ symbol: "SOL", isUp: true, entryOddsUsd: 0.54 });

    const parsedDash = parseRoom5mCallout(makeCallout({ marketSymbol: "btc-5m", isLong: false, price: 0.46 }));
    expect(parsedDash).toMatchObject({ symbol: "BTC", isUp: false, entryOddsUsd: 0.46 });

    expect(parseRoom5mCallout(makeCallout({ marketSymbol: "SOL" }))).toBeNull();
    expect(parseRoom5mCallout(makeCallout({ marketSymbol: "BTC-PERP" }))).toBeNull();
  });

  it("builds a deduplicated per-participant UP/DOWN tally scoped strictly to the active 5m round window", () => {
    const round = {
      symbol: "SOL",
      beginAtSec: 1_700_000_000,
      closeTimeSec: 1_700_000_300,
    };

    const callouts: RoomTradeCallout[] = [
      // Latest pick by Alice (flipped to DOWN inside active round)
      makeCallout({ id: "c4", participantId: "alice", isLong: false, price: 0.48, createdAtMs: 1_700_000_200_000 }),
      // Bob picked UP inside active round
      makeCallout({ id: "c3", participantId: "bob", isLong: true, price: 0.55, createdAtMs: 1_700_000_150_000 }),
      // Earlier pick by Alice in same round (should be superseded by c4)
      makeCallout({ id: "c2", participantId: "alice", isLong: true, price: 0.52, createdAtMs: 1_700_000_050_000 }),
      // Stale pick from previous 5m round (must be excluded!)
      makeCallout({ id: "c1", participantId: "charlie", isLong: true, price: 0.51, createdAtMs: 1_699_999_950_000 }),
      // Different asset (must be excluded!)
      makeCallout({ id: "c0", participantId: "dana", marketSymbol: "BTC 5m", isLong: true, createdAtMs: 1_700_000_180_000 }),
    ];

    const tally = buildRoom5mTally(callouts, round);
    expect(tally.upCount).toBe(1);
    expect(tally.downCount).toBe(1);
    expect(tally.picks.map((p) => p.participantId)).toEqual(["alice", "bob"]);
    expect(tally.latestPick?.id).toBe("c4");
    expect(tally.latestPick?.isUp).toBe(false);
  });
});
