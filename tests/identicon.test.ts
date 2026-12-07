import { describe, expect, it } from "vitest";
import {
  javaHashCode,
  roomAvatarAccentIndex,
  roomIdenticonBits,
  roomParticipantDisplayLabel,
} from "../src/shared/identicon";

describe("identicon", () => {
  it("matches Kotlin String.hashCode and 15-bit identicon density guarantee", () => {
    expect(javaHashCode("alice")).toBe(92903040);
    for (const seed of [-123456, 0, 1, 42, 92903040, 0x7fffffff]) {
      const mask = roomIdenticonBits(seed);
      expect(mask).toBeGreaterThan(0);
      expect(mask).toBeLessThanOrEqual(0x7fff);
      let bits = 0;
      for (let i = 0; i < 15; i++) {
        if ((mask >>> i) & 1) bits++;
      }
      expect(bits).toBeGreaterThanOrEqual(6);
      const idx = roomAvatarAccentIndex(seed, 6);
      expect(idx).toBeGreaterThanOrEqual(0);
      expect(idx).toBeLessThan(6);
    }
  });

  it("formats participant display labels cleanly", () => {
    expect(
      roomParticipantDisplayLabel(
        { id: "7xK9pQ2mN8rV3tW5yZ1aB4cD6eF8gH9jK2mP:ab12", avatarSeed: 1, role: "owner" },
        "fallback",
      ),
    ).toBe("7xK9pQ…K2mP");
    expect(
      roomParticipantDisplayLabel(
        { id: "alice:1", avatarSeed: 1, displayName: "Alex", role: "editor" },
        "fallback",
      ),
    ).toBe("Alex");
  });
});
