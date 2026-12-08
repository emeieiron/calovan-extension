import { describe, expect, it } from "vitest";
import {
  applyRoomSocketEvent,
  computePositionRoePercent,
  createInitialRoomState,
  normalizeBaseSymbol,
  shouldCloseRoomOnLeave,
} from "../src/shared/roomReducer";
import type { RoomJoinResponseDto, SyncedChartDrawing } from "../src/shared/roomTypes";

const baseJoin: RoomJoinResponseDto = {
  roomId: "2XWXNU",
  marketId: "SOL",
  marketSymbol: "SOL",
  participantId: "alice:1",
  participantToken: "tok-123",
  role: "owner",
  endsAt: Date.now() + 3_600_000,
  snapshot: {
    roomId: "2XWXNU",
    marketId: "SOL",
    marketSymbol: "SOL",
    ownerId: "alice:1",
    presenterId: "alice:1",
    settings: { hostOnlyDraw: false, locked: false },
    viewport: { timeframe: "FIVE_MINUTES", updatedAtMs: 100 },
    participants: [{ id: "alice:1", avatarSeed: 1, venue: "phoenix", role: "owner" }],
    drawings: [],
    positions: [],
  },
};

describe("roomReducer", () => {
  it("normalizes cross-venue market symbols cleanly", () => {
    expect(normalizeBaseSymbol("SOL-PERP")).toBe("SOL");
    expect(normalizeBaseSymbol("btc/usd")).toBe("BTC");
    expect(normalizeBaseSymbol("SPCX")).toBe("SPCX");
  });

  it("computes leveraged ROE percent for longs and shorts", () => {
    expect(computePositionRoePercent({ isLong: true, entryPrice: 100, leverage: 10 }, 105)).toBeCloseTo(50);
    expect(computePositionRoePercent({ isLong: false, entryPrice: 100, leverage: 5 }, 96)).toBeCloseTo(20);
  });

  it("enforces monotonic drawing revisions and resets state on market_changed", () => {
    let state = createInitialRoomState(baseJoin);
    const v2: SyncedChartDrawing = {
      type: "horizontal_level",
      id: "lvl-1",
      price: 185,
      authorId: "bob:2",
      updatedAtMs: 200,
      revision: 2,
    };
    const staleV1: SyncedChartDrawing = { ...v2, price: 180, revision: 1 };

    state = applyRoomSocketEvent(state, { type: "drawing_upserted", drawing: v2 });
    expect(state.drawings).toHaveLength(1);
    expect((state.drawings[0] as Extract<SyncedChartDrawing, { type: "horizontal_level" }>).price).toBe(185);

    state = applyRoomSocketEvent(state, { type: "drawing_upserted", drawing: staleV1 });
    expect((state.drawings[0] as Extract<SyncedChartDrawing, { type: "horizontal_level" }>).price).toBe(185);

    state = applyRoomSocketEvent(state, {
      type: "market_changed",
      marketId: "BTC",
      marketSymbol: "BTC",
      viewport: { timeframe: "FIFTEEN_MINUTES", updatedAtMs: 300 },
    });
    expect(state.marketSymbol).toBe("BTC");
    expect(state.drawings).toHaveLength(0);
    expect(state.positions).toHaveLength(0);
  });

  it("tracks trade callouts and reactions", () => {
    let state = createInitialRoomState(baseJoin);
    state = applyRoomSocketEvent(state, {
      type: "trade_callout",
      callout: {
        id: "c1",
        participantId: "bob:2",
        avatarSeed: 22,
        action: "opened",
        isLong: true,
        price: 186.4,
        leverage: 10,
        marketSymbol: "SOL",
        createdAtMs: 1000,
      },
    });
    expect(state.activeCalloutBanner?.price).toBe(186.4);
    expect(state.tradeCallouts).toHaveLength(1);

    state = applyRoomSocketEvent(state, {
      type: "reaction_added",
      reaction: {
        id: "r1",
        participantId: "bob:2",
        avatarSeed: 22,
        kind: "fire",
        createdAtMs: 1100,
      },
    });
    expect(state.reactions).toHaveLength(1);
    expect(state.reactions[0].kind).toBe("fire");
  });

  it("tracks editing locks and prunes them on release, drawing removal, and participant departure", () => {
    let state = createInitialRoomState(baseJoin);
    state = applyRoomSocketEvent(state, {
      type: "presence",
      participants: [
        { id: "alice:1", avatarSeed: 1, venue: "phoenix", role: "owner" },
        { id: "bob:2", avatarSeed: 2, venue: "hyperliquid", role: "editor" },
      ],
    });
    state = applyRoomSocketEvent(state, {
      type: "editing_lock",
      participantId: "bob:2",
      drawingId: "setup-1",
    });
    expect(state.editingLocks["setup-1"]).toBe("bob:2");

    // Moving to another drawing transfers the lock cleanly
    state = applyRoomSocketEvent(state, {
      type: "editing_lock",
      participantId: "bob:2",
      drawingId: "setup-2",
    });
    expect(state.editingLocks["setup-1"]).toBeUndefined();
    expect(state.editingLocks["setup-2"]).toBe("bob:2");

    // Deleting a locked drawing clears its lock
    state = applyRoomSocketEvent(state, { type: "drawing_removed", drawingId: "setup-2" });
    expect(state.editingLocks["setup-2"]).toBeUndefined();

    // Departing participant's stale lock is pruned on presence update
    state = applyRoomSocketEvent(state, {
      type: "editing_lock",
      participantId: "bob:2",
      drawingId: "setup-3",
    });
    state = applyRoomSocketEvent(state, {
      type: "presence",
      participants: [{ id: "alice:1", avatarSeed: 1, venue: "phoenix", role: "owner" }],
    });
    expect(state.editingLocks["setup-3"]).toBeUndefined();
  });

  it("defaults leave to closing the room only when 1 or fewer traders remain", () => {
    const solo = createInitialRoomState(baseJoin);
    expect(shouldCloseRoomOnLeave(solo)).toBe(true);

    const multi = applyRoomSocketEvent(solo, {
      type: "presence",
      participants: [
        { id: "alice:1", avatarSeed: 1, venue: "phoenix", role: "owner" },
        { id: "bob:2", avatarSeed: 2, venue: "phoenix", role: "editor" },
      ],
    });
    expect(shouldCloseRoomOnLeave(multi)).toBe(false);
    expect(shouldCloseRoomOnLeave(null)).toBe(false);
  });

  it("extracts and updates hostVenue from snapshot venue or owner participant venue", () => {
    const joinedFromDecibel = createInitialRoomState({
      ...baseJoin,
      participantId: "bob:2",
      role: "editor",
      snapshot: {
        ...baseJoin.snapshot,
        ownerId: "alice:1",
        participants: [
          { id: "alice:1", avatarSeed: 1, venue: "Decibel", role: "owner" },
          { id: "bob:2", avatarSeed: 2, venue: "phoenix", role: "editor" },
        ],
      },
    });
    expect(joinedFromDecibel.hostVenue).toBe("decibel");

    // Host transfer updates hostVenue to the new owner's venue
    const transferred = applyRoomSocketEvent(joinedFromDecibel, {
      type: "room_meta_updated",
      ownerId: "bob:2",
      presenterId: "bob:2",
      settings: { hostOnlyDraw: false, locked: false },
    });
    expect(transferred.hostVenue).toBe("phoenix");

    // Explicit snapshot.venue takes precedence when present
    const fromSnapshotVenue = applyRoomSocketEvent(transferred, {
      type: "snapshot",
      ...baseJoin.snapshot,
      venue: "hyperliquid",
    });
    expect(fromSnapshotVenue.hostVenue).toBe("hyperliquid");
  });
});
