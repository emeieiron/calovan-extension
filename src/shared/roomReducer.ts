import type {
  ActiveRoomState,
  RoomJoinResponseDto,
  RoomParticipant,
  RoomSocketEvent,
  SyncedChartDrawing,
  SyncedRoomPosition,
} from "./roomTypes";

export const MAX_TRADE_CALLOUTS = 8;
export const MAX_REACTIONS = 6;

export function normalizeBaseSymbol(raw: string): string {
  return raw
    .trim()
    .toUpperCase()
    .replace(/-PERP$/i, "")
    .replace(/\/USD$/i, "")
    .replace(/\/USDC$/i, "")
    .split(/[-/_]/)[0]
    ?.trim() ?? "";
}

export function computePositionRoePercent(
  position: Pick<SyncedRoomPosition, "entryPrice" | "isLong" | "leverage">,
  markPrice: number,
): number | null {
  if (
    !Number.isFinite(markPrice) ||
    markPrice <= 0 ||
    !Number.isFinite(position.entryPrice) ||
    position.entryPrice <= 0
  ) {
    return null;
  }
  const dir = position.isLong ? 1 : -1;
  const move = ((markPrice - position.entryPrice) / position.entryPrice) * dir;
  return move * Math.max(1, position.leverage) * 100;
}

function resolveHostVenue(
  explicitVenue: string | null | undefined,
  participants: ReadonlyArray<RoomParticipant> | null | undefined,
  ownerId: string,
  fallbackVenue: string | null = null,
): string | null {
  const direct = explicitVenue?.trim().toLowerCase();
  if (direct) return direct;
  const owner = (participants ?? []).find(
    (p) => (ownerId && p.id === ownerId) || p.role === "owner",
  );
  const ownerVenue = owner?.venue?.trim().toLowerCase();
  if (ownerVenue) return ownerVenue;
  const fallback = fallbackVenue?.trim().toLowerCase();
  return fallback || null;
}

export function createInitialRoomState(joined: RoomJoinResponseDto): ActiveRoomState {
  const snap = joined.snapshot;
  const isHost = joined.role === "owner" || snap.ownerId === joined.participantId;
  const ownerId = snap.ownerId || (isHost ? joined.participantId : "");
  const marketSymbol = normalizeBaseSymbol(joined.marketSymbol || joined.marketId) || joined.marketId;
  const hostVenue = resolveHostVenue(
    joined.venue ?? snap.venue,
    snap.participants,
    ownerId,
    isHost ? "phoenix" : null,
  );

  return {
    roomId: joined.roomId,
    marketId: joined.marketId,
    marketSymbol,
    hostVenue,
    participantId: joined.participantId,
    participantToken: joined.participantToken,
    ownerId,
    presenterId: snap.presenterId || snap.ownerId || joined.participantId,
    isHost,
    connected: false,
    hostOnlyDraw: Boolean(snap.settings?.hostOnlyDraw),
    locked: Boolean(snap.settings?.locked),
    followingPresenter: !isHost,
    viewport: snap.viewport ?? { timeframe: "FIVE_MINUTES", updatedAtMs: Date.now() },
    participants: snap.participants ?? [],
    drawings: snap.drawings ?? [],
    positions: (snap.positions ?? []).map((p) => ({
      ...p,
      isSelf: p.participantId === joined.participantId,
    })),
    editingLocks: {},
    laserPointers: {},
    tradeCallouts: [],
    activeCalloutBanner: null,
    reactions: [],
    notice: null,
    endsAt: joined.endsAt,
  };
}

export function upsertDrawingInList(
  drawings: SyncedChartDrawing[],
  incoming: SyncedChartDrawing,
): SyncedChartDrawing[] {
  const idx = drawings.findIndex((d) => d.id === incoming.id);
  if (idx < 0) return [...drawings, incoming];
  const existing = drawings[idx];
  if (existing.revision > 0 && incoming.revision > 0 && incoming.revision < existing.revision) {
    return drawings;
  }
  const next = drawings.slice();
  next[idx] = incoming;
  return next;
}

export interface RoomEventOptions {
  localDraggingDrawingId?: string | null;
}

export function applyRoomSocketEvent(
  state: ActiveRoomState,
  event: RoomSocketEvent,
  options: RoomEventOptions = {},
): ActiveRoomState {
  switch (event.type) {
    case "pong":
      return state;

    case "snapshot": {
      const isHost = event.ownerId === state.participantId;
      let mergedDrawings = event.drawings ?? [];
      if (options.localDraggingDrawingId) {
        const localDrag = state.drawings.find((d) => d.id === options.localDraggingDrawingId);
        if (localDrag) {
          mergedDrawings = upsertDrawingInList(mergedDrawings, localDrag);
        }
      }
      return {
        ...state,
        connected: true,
        marketId: event.marketId || state.marketId,
        marketSymbol:
          normalizeBaseSymbol(event.marketSymbol || event.marketId || state.marketSymbol) ||
          state.marketSymbol,
        hostVenue: resolveHostVenue(
          event.venue,
          event.participants,
          event.ownerId,
          state.hostVenue ?? null,
        ),
        ownerId: event.ownerId,
        presenterId: event.presenterId || event.ownerId,
        isHost,
        hostOnlyDraw: Boolean(event.settings?.hostOnlyDraw),
        locked: Boolean(event.settings?.locked),
        viewport: event.viewport ?? state.viewport,
        participants: event.participants ?? [],
        drawings: mergedDrawings,
        positions: (event.positions ?? []).map((p) => ({
          ...p,
          isSelf: p.participantId === state.participantId,
        })),
      };
    }

    case "presence": {
      const activeIds = new Set(event.participants.map((p) => p.id));
      const nextLocks: Record<string, string> = {};
      for (const [dId, pId] of Object.entries(state.editingLocks)) {
        if (activeIds.has(pId)) nextLocks[dId] = pId;
      }
      return { ...state, participants: event.participants, editingLocks: nextLocks };
    }

    case "drawing_upserted": {
      if (event.drawing.id === options.localDraggingDrawingId) return state;
      return {
        ...state,
        drawings: upsertDrawingInList(state.drawings, event.drawing),
      };
    }

    case "drawing_removed": {
      if (event.drawingId === options.localDraggingDrawingId) return state;
      const nextLocks = { ...state.editingLocks };
      delete nextLocks[event.drawingId];
      return {
        ...state,
        drawings: state.drawings.filter((d) => d.id !== event.drawingId),
        editingLocks: nextLocks,
      };
    }

    case "drawings_cleared":
      return {
        ...state,
        drawings: [],
        editingLocks: {},
        notice: "Host cleared all drawings.",
      };

    case "positions_updated":
      return {
        ...state,
        positions: event.positions.map((p) => ({
          ...p,
          isSelf: p.participantId === state.participantId,
        })),
      };

    case "viewport_updated":
      return {
        ...state,
        presenterId: event.presenterId || state.presenterId,
        viewport: event.viewport,
      };

    case "room_meta_updated": {
      const nextIsHost = event.ownerId === state.participantId;
      const promoted = !state.isHost && nextIsHost;
      const updatedParticipants = state.participants.map((p) => ({
        ...p,
        role: p.id === event.ownerId ? ("owner" as const) : ("editor" as const),
      }));
      return {
        ...state,
        ownerId: event.ownerId,
        presenterId: event.presenterId || event.ownerId,
        isHost: nextIsHost,
        hostVenue: resolveHostVenue(
          null,
          updatedParticipants,
          event.ownerId,
          state.hostVenue ?? null,
        ),
        hostOnlyDraw: event.settings.hostOnlyDraw,
        locked: event.settings.locked,
        participants: updatedParticipants,
        notice: promoted ? "You are now the host." : state.notice,
      };
    }

    case "market_changed": {
      const nextSymbol = normalizeBaseSymbol(event.marketSymbol || event.marketId) || event.marketId;
      return {
        ...state,
        marketId: event.marketId,
        marketSymbol: nextSymbol,
        drawings: [],
        positions: [],
        editingLocks: {},
        laserPointers: {},
        viewport: event.viewport,
        followingPresenter: state.presenterId !== state.participantId,
        notice: `Moved room to ${nextSymbol}.`,
      };
    }

    case "editing_lock": {
      const nextLocks: Record<string, string> = {};
      for (const [dId, pId] of Object.entries(state.editingLocks)) {
        if (pId !== event.participantId) nextLocks[dId] = pId;
      }
      if (event.drawingId) {
        nextLocks[event.drawingId] = event.participantId;
      }
      return { ...state, editingLocks: nextLocks };
    }

    case "force_mute":
      return { ...state, notice: "Host muted your microphone." };

    case "pointer_updated": {
      const nextPointers = { ...state.laserPointers };
      if (event.timeMs === null || event.price === null) {
        delete nextPointers[event.participantId];
      } else {
        nextPointers[event.participantId] = {
          participantId: event.participantId,
          avatarSeed: event.avatarSeed,
          displayName: event.displayName,
          timeMs: event.timeMs,
          price: event.price,
          updatedAtMs: event.updatedAtMs,
        };
      }
      return { ...state, laserPointers: nextPointers };
    }

    case "trade_callout":
      return {
        ...state,
        tradeCallouts: [...state.tradeCallouts, event.callout].slice(-MAX_TRADE_CALLOUTS),
        activeCalloutBanner: event.callout,
      };

    case "reaction_added":
      return {
        ...state,
        reactions: [...state.reactions, event.reaction].slice(-MAX_REACTIONS),
      };

    case "room_ended":
      return state;

    case "error": {
      if (event.code === "drawing_limit" && event.drawingId) {
        return {
          ...state,
          drawings: state.drawings.filter((d) => d.id !== event.drawingId),
          notice: event.message,
        };
      }
      return { ...state, notice: event.message };
    }
  }
}

/**
 * When a lone trader leaves a room (`participants.length <= 1`), the default exit action
 * closes/ends the room instead of stranding an empty room open during the grace window.
 */
export function shouldCloseRoomOnLeave(
  room: Pick<ActiveRoomState, "participants"> | null | undefined,
): boolean {
  if (!room) return false;
  return room.participants.length <= 1;
}
