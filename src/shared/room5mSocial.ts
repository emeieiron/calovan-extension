import { normalizeBaseSymbol } from "./roomReducer";
import type { RoomTradeCallout } from "./roomTypes";
import type { Jupiter5mRound } from "../venues/jupiter/jupiterPredictionApi";

const FIVE_MIN_MARKER_RE = /^([A-Z0-9]{2,12})(?:\s+|-)5M$/i;

export interface ParsedRoom5mCallout {
  id: string;
  participantId: string;
  avatarSeed: number;
  displayName?: string;
  symbol: string;
  isUp: boolean;
  entryOddsUsd: number | null;
  createdAtMs: number;
}

export interface Room5mRoundTally {
  upCount: number;
  downCount: number;
  picks: ParsedRoom5mCallout[];
  latestPick: ParsedRoom5mCallout | null;
}

export function encodeRoom5mMarketTag(symbol: string): string {
  const base = normalizeBaseSymbol(symbol) || "SOL";
  return `${base} 5m`;
}

/**
 * Parses a `RoomTradeCallout` if it represents a social Jupiter 5m prediction pick
 * (`SOL 5m` or `SOL-5M`).
 */
export function parseRoom5mCallout(
  callout: RoomTradeCallout | null | undefined,
): ParsedRoom5mCallout | null {
  if (!callout?.marketSymbol) return null;
  const match = callout.marketSymbol.trim().match(FIVE_MIN_MARKER_RE);
  if (!match) return null;
  const symbol = normalizeBaseSymbol(match[1]);
  if (!symbol) return null;
  const entryOddsUsd =
    Number.isFinite(callout.price) && callout.price > 0 && callout.price <= 1.05
      ? callout.price
      : null;
  return {
    id: callout.id,
    participantId: callout.participantId,
    avatarSeed: callout.avatarSeed,
    displayName: callout.displayName,
    symbol,
    isUp: callout.isLong,
    entryOddsUsd,
    createdAtMs: callout.createdAtMs,
  };
}

/**
 * Extracts deduplicated per-participant UP/DOWN picks for the currently active 5m round.
 * Automatically resets whenever a new 5-minute round starts.
 */
export function buildRoom5mTally(
  callouts: ReadonlyArray<RoomTradeCallout>,
  round: Pick<Jupiter5mRound, "symbol" | "beginAtSec" | "closeTimeSec"> | null,
): Room5mRoundTally {
  if (!round) {
    return { upCount: 0, downCount: 0, picks: [], latestPick: null };
  }
  const targetSym = normalizeBaseSymbol(round.symbol);
  const startMs = round.beginAtSec * 1000;
  const endMs = round.closeTimeSec * 1000;

  const byParticipant = new Map<string, ParsedRoom5mCallout>();
  let latestPick: ParsedRoom5mCallout | null = null;

  for (const raw of callouts) {
    const parsed = parseRoom5mCallout(raw);
    if (!parsed || parsed.symbol !== targetSym) continue;
    if (parsed.createdAtMs < startMs || parsed.createdAtMs > endMs) continue;
    if (!latestPick || parsed.createdAtMs > latestPick.createdAtMs) {
      latestPick = parsed;
    }
    const existing = byParticipant.get(parsed.participantId);
    if (!existing || parsed.createdAtMs > existing.createdAtMs) {
      byParticipant.set(parsed.participantId, parsed);
    }
  }

  const picks = Array.from(byParticipant.values()).sort((a, b) => b.createdAtMs - a.createdAtMs);
  let upCount = 0;
  let downCount = 0;
  for (const p of picks) {
    if (p.isUp) upCount += 1;
    else downCount += 1;
  }

  return { upCount, downCount, picks, latestPick };
}
