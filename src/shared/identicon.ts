import type { RoomParticipant } from "./roomTypes";

export const AVATAR_ACCENTS = [
  "#C4F564", // Positive lime
  "#64D9E7", // Indicator cyan
  "#FF766B", // Negative coral
  "#F5B942", // Warning amber
  "#B39DFF", // Soft violet
  "#7BE8B4", // Mint
] as const;

export function javaHashCode(str: string): number {
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    hash = (Math.imul(31, hash) + str.charCodeAt(i)) | 0;
  }
  return hash;
}

export function roomAvatarAccentIndex(seed: number, paletteSize = AVATAR_ACCENTS.length): number {
  if (paletteSize <= 0) throw new Error("paletteSize must be positive");
  return (seed & 0x7fffffff) % paletteSize;
}

export function roomAvatarAccent(seed: number): string {
  return AVATAR_ACCENTS[roomAvatarAccentIndex(seed, AVATAR_ACCENTS.length)];
}

function countOneBits(n: number): number {
  let v = n >>> 0;
  let count = 0;
  while (v !== 0) {
    v &= v - 1;
    count++;
  }
  return count;
}

/** Deterministic 15-bit half-grid mask — exact bit-for-bit parity with TradeRoomPresentation.kt. */
export function roomIdenticonBits(seed: number): number {
  let h = Math.imul(seed | 0, -0x61c88647);
  h = h ^ (h >>> 16);
  h = Math.imul(h, -0x7a143595);
  h = h ^ (h >>> 13);
  let mask = h & 0x7fff;
  if (countOneBits(mask) < 6) {
    mask |= 0x2ad5;
  }
  return mask;
}

export function roomParticipantDisplayLabel(
  participant: RoomParticipant | undefined,
  fallbackId: string,
): string {
  const custom = participant?.displayName?.trim();
  if (custom) return custom;
  const rawId = (participant?.id ?? fallbackId).split(":")[0] ?? fallbackId;
  return rawId.length <= 14 ? rawId : `${rawId.slice(0, 6)}…${rawId.slice(-4)}`;
}

export function formatSignedPercent(value: number): string {
  const sign = value >= 0 ? "+" : "−";
  return `${sign}${Math.abs(value).toFixed(2)}%`;
}

export function formatPrice(price: number): string {
  if (!Number.isFinite(price)) return "$0.00";
  const abs = Math.abs(price);
  const decimals = abs >= 1000 ? 2 : abs >= 10 ? 2 : abs >= 1 ? 3 : 4;
  return `$${price.toLocaleString("en-US", {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  })}`;
}

export function formatCompactUsd(val: number): string {
  if (!Number.isFinite(val) || val <= 0) return "—";
  if (val >= 1_000_000_000) return `$${(val / 1_000_000_000).toFixed(2)}B`;
  if (val >= 1_000_000) return `$${(val / 1_000_000).toFixed(val >= 100_000_000 ? 0 : 1)}M`;
  if (val >= 1_000) return `$${(val / 1_000).toFixed(val >= 100_000 ? 0 : 1)}K`;
  return `$${Math.round(val)}`;
}

export function formatVenueLabel(venue?: string): string {
  switch (venue?.toLowerCase()) {
    case "phoenix":
      return "Phoenix";
    case "jupiter":
      return "Jupiter";
    case "hyperliquid":
      return "Hyperliquid";
    case "decibel":
      return "Decibel";
    default:
      return venue ? venue.slice(0, 1).toUpperCase() + venue.slice(1) : "Calovan";
  }
}
