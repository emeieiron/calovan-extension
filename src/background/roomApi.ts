import type {
  ChartTimeframe,
  RoomJoinResponseDto,
  RoomVoiceTokenDto,
} from "../shared/roomTypes";

export interface CreateRoomInput {
  baseUrl: string;
  marketId: string;
  marketSymbol: string;
  participantId: string;
  avatarSeed: number;
  displayName?: string;
  venue: string;
  timeframe: ChartTimeframe;
}

export interface JoinRoomInput {
  baseUrl: string;
  roomId: string;
  participantId: string;
  avatarSeed: number;
  displayName?: string;
  venue: string;
  existingToken?: string;
}

async function parseJsonOrThrow<T>(res: Response, fallback: string): Promise<T> {
  const text = await res.text();
  let parsed: unknown = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }
  }
  if (!res.ok) {
    const serverMsg =
      parsed && typeof parsed === "object" && "message" in parsed && typeof (parsed as { message: unknown }).message === "string"
        ? (parsed as { message: string }).message
        : null;
    throw new Error(serverMsg || `${fallback} (HTTP ${res.status})`);
  }
  return parsed as T;
}

function cleanBase(baseUrl: string): string {
  return baseUrl.trim().replace(/\/+$/, "");
}

export async function createRoomApi(input: CreateRoomInput): Promise<RoomJoinResponseDto> {
  const res = await fetch(`${cleanBase(input.baseUrl)}/rooms/v1`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      marketId: input.marketId,
      marketSymbol: input.marketSymbol,
      participantId: input.participantId,
      avatarSeed: input.avatarSeed,
      ...(input.displayName?.trim() ? { displayName: input.displayName.trim() } : {}),
      venue: input.venue,
      timeframe: input.timeframe,
    }),
  });
  return parseJsonOrThrow<RoomJoinResponseDto>(res, "Could not start live room");
}

export async function joinRoomApi(input: JoinRoomInput): Promise<RoomJoinResponseDto> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (input.existingToken) {
    headers.Authorization = `Bearer ${input.existingToken}`;
  }
  const res = await fetch(
    `${cleanBase(input.baseUrl)}/rooms/v1/${encodeURIComponent(input.roomId)}/join`,
    {
      method: "POST",
      headers,
      body: JSON.stringify({
        participantId: input.participantId,
        avatarSeed: input.avatarSeed,
        ...(input.displayName?.trim() ? { displayName: input.displayName.trim() } : {}),
        venue: input.venue,
      }),
    },
  );
  return parseJsonOrThrow<RoomJoinResponseDto>(res, "Could not join live room");
}

export async function requestVoiceTokenApi(
  baseUrl: string,
  roomId: string,
  participantToken: string,
): Promise<RoomVoiceTokenDto> {
  const res = await fetch(
    `${cleanBase(baseUrl)}/rooms/v1/${encodeURIComponent(roomId)}/voice`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${participantToken}`,
      },
    },
  );
  return parseJsonOrThrow<RoomVoiceTokenDto>(res, "Room audio could not connect");
}

export async function leaveRoomApi(
  baseUrl: string,
  roomId: string,
  participantToken: string,
): Promise<void> {
  const res = await fetch(
    `${cleanBase(baseUrl)}/rooms/v1/${encodeURIComponent(roomId)}/leave`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${participantToken}`,
      },
    },
  );
  if (!res.ok && res.status !== 404 && res.status !== 410 && res.status !== 401) {
    await parseJsonOrThrow<unknown>(res, "Could not leave room");
  }
}

export async function endRoomApi(
  baseUrl: string,
  roomId: string,
  participantToken: string,
): Promise<void> {
  const res = await fetch(
    `${cleanBase(baseUrl)}/rooms/v1/${encodeURIComponent(roomId)}/end`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${participantToken}`,
      },
    },
  );
  if (!res.ok && res.status !== 404 && res.status !== 410 && res.status !== 401) {
    await parseJsonOrThrow<unknown>(res, "Could not end room");
  }
}
