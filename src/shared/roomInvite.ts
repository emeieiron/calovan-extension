import { DEFAULT_ROOM_BASE_URL } from "./roomTypes";

export interface RoomInvite {
  roomId: string;
  marketId?: string;
  venueId?: string;
}

const ROOM_CODE_REGEX = /^[A-Za-z0-9_-]{4,64}$/;
const SHORT_CODE_REGEX = /^[A-Za-z0-9]{6}$/;
const APP_SCHEME_REGEX = /^(calovan|flare)(-[a-z0-9]+)?$/;
const VENUE_ID_REGEX = /^[a-z0-9-]{2,32}$/;

export function normalizeRoomCode(raw: string): string | null {
  const trimmed = raw.trim();
  if (!ROOM_CODE_REGEX.test(trimmed)) return null;
  if (trimmed === "." || trimmed === "..") return null;
  return SHORT_CODE_REGEX.test(trimmed) ? trimmed.toUpperCase() : trimmed;
}

export function formatRoomInviteUrl(
  roomId: string,
  baseUrl: string = DEFAULT_ROOM_BASE_URL,
  venueId?: string | null,
): string {
  const normalizedId = normalizeRoomCode(roomId) ?? roomId.trim();
  const cleanBase = baseUrl.trim().replace(/\/+$/, "");
  const cleanVenue = venueId?.trim().toLowerCase();
  if (cleanVenue && VENUE_ID_REGEX.test(cleanVenue)) {
    return `${cleanBase}/r/${encodeURIComponent(normalizedId)}?venue=${encodeURIComponent(cleanVenue)}`;
  }
  return `${cleanBase}/r/${encodeURIComponent(normalizedId)}`;
}

export function parseRoomInvite(raw: string): RoomInvite | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  if (!trimmed.includes("://")) {
    const normalized = normalizeRoomCode(trimmed);
    return normalized ? { roomId: normalized } : null;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  const scheme = parsed.protocol.replace(/:$/, "").toLowerCase();
  const isAppScheme = APP_SCHEME_REGEX.test(scheme);
  const isHttpScheme = scheme === "https" || scheme === "http";
  if (!isAppScheme && !isHttpScheme) return null;

  const segments = parsed.pathname.split("/").filter(Boolean);
  let rawRoomId: string | null = null;

  if (isAppScheme && parsed.hostname.toLowerCase() === "room") {
    if (segments.length !== 1) return null;
    rawRoomId = segments[0];
  } else if (
    isHttpScheme &&
    segments.length === 2 &&
    (segments[0].toLowerCase() === "r" || segments[0].toLowerCase() === "room")
  ) {
    rawRoomId = segments[1];
  } else if (isHttpScheme) {
    // Also support direct phoenix.trade links carrying ?calovanRoom=CODE or ?flareRoom=CODE
    const fromQuery =
      parsed.searchParams.get("calovanRoom") ?? parsed.searchParams.get("flareRoom");
    if (fromQuery) rawRoomId = fromQuery;
  }

  if (!rawRoomId) return null;
  const roomId = normalizeRoomCode(rawRoomId);
  if (!roomId) return null;

  const marketParam = parsed.searchParams.get("market")?.trim();
  const marketId =
    marketParam && marketParam.length > 0 && marketParam.length <= 128 ? marketParam : undefined;

  const venueParam = parsed.searchParams.get("venue")?.trim().toLowerCase();
  const queryVenue = venueParam && VENUE_ID_REGEX.test(venueParam) ? venueParam : undefined;

  let schemeVenue: string | undefined;
  if (isAppScheme) {
    const suffix = scheme.startsWith("calovan-")
      ? scheme.slice("calovan-".length)
      : scheme.startsWith("flare-")
        ? scheme.slice("flare-".length)
        : "";
    if (suffix && VENUE_ID_REGEX.test(suffix)) {
      schemeVenue = suffix;
    }
  }

  return {
    roomId,
    ...(marketId ? { marketId } : {}),
    ...(queryVenue || schemeVenue ? { venueId: queryVenue ?? schemeVenue } : {}),
  };
}
