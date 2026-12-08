import { describe, expect, it } from "vitest";
import { formatRoomInviteUrl, normalizeRoomCode, parseRoomInvite } from "../src/shared/roomInvite";

describe("roomInvite", () => {
  it("normalizes 6-character room codes to uppercase", () => {
    expect(normalizeRoomCode("2xwxnu")).toBe("2XWXNU");
    expect(normalizeRoomCode("  ab34cd ")).toBe("AB34CD");
    expect(normalizeRoomCode("..")).toBeNull();
    expect(normalizeRoomCode("ab")).toBeNull();
  });

  it("formats live.calovan.xyz invite links with phoenix venue", () => {
    expect(formatRoomInviteUrl("2xwxnu", "https://live.calovan.xyz/", "phoenix")).toBe(
      "https://live.calovan.xyz/r/2XWXNU?venue=phoenix",
    );
  });

  it("parses raw codes, live.calovan.xyz and legacy live.mcxross.xyz links, app deep links, and phoenix.trade query invites", () => {
    expect(parseRoomInvite("2xwxnu")).toEqual({ roomId: "2XWXNU" });
    expect(parseRoomInvite("https://live.calovan.xyz/r/2xwxnu?venue=phoenix&market=SOL")).toEqual({
      roomId: "2XWXNU",
      marketId: "SOL",
      venueId: "phoenix",
    });
    expect(parseRoomInvite("https://live.mcxross.xyz/r/2xwxnu?venue=phoenix&market=SOL")).toEqual({
      roomId: "2XWXNU",
      marketId: "SOL",
      venueId: "phoenix",
    });
    expect(parseRoomInvite("flare-jupiter://room/2xwxnu?market=SOL-PERP")).toEqual({
      roomId: "2XWXNU",
      marketId: "SOL-PERP",
      venueId: "jupiter",
    });
    expect(parseRoomInvite("https://www.phoenix.trade/SOL?calovanRoom=2xwxnu")).toEqual({
      roomId: "2XWXNU",
    });
    expect(parseRoomInvite("https://www.phoenix.trade/markets/SOL?calovanRoom=2xwxnu")).toEqual({
      roomId: "2XWXNU",
    });
    expect(parseRoomInvite("javascript:alert(1)")).toBeNull();
  });
});
