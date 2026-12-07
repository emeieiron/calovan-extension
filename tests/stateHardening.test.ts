import { describe, expect, it } from "vitest";
import {
  isMatchingGeneration,
  SerializedStateStore,
  shouldApplySnapshot,
  shouldPersistErrorToRoomSession,
} from "../src/background/stateStore";
import {
  DEFAULT_PIP_WALLET_STATUS,
  DEFAULT_PREFERENCES,
  type ExtensionStateSnapshot,
} from "../src/shared/roomTypes";

function makeSnapshot(
  stateVersion: number,
  sessionGeneration: number,
  inRoom: boolean,
): ExtensionStateSnapshot {
  return {
    stateVersion,
    sessionGeneration,
    room: inRoom
      ? ({
          roomId: "NFZD39",
          marketId: "SOL",
          marketSymbol: "SOL",
          participantId: "alice",
          participantToken: "tok",
          ownerId: "alice",
          presenterId: "alice",
          isHost: true,
          connected: true,
          hostOnlyDraw: false,
          locked: false,
          followingPresenter: true,
          viewport: { timeframe: "FIVE_MINUTES", updatedAtMs: 1 },
          participants: [],
          drawings: [],
          positions: [],
          editingLocks: {},
          laserPointers: {},
          tradeCallouts: [],
          activeCalloutBanner: null,
          activeAlertBanner: null,
          reactions: [],
          notice: null,
          endsAt: 0,
        })
      : null,
    busy: false,
    error: null,
    voice: {
      status: "IDLE",
      micMuted: true,
      error: null,
      activeSpeakerId: null,
      unmutedParticipantIds: [],
    },
    preferences: DEFAULT_PREFERENCES,
    pipWallet: DEFAULT_PIP_WALLET_STATUS,
    markPrices: {},
    lastPrefillNotice: null,
  };
}

describe("stateHardening (leave/end race & multi-window ordering)", () => {
  it("serializes concurrent storage updates so mark-price ticks can never resurrect a left room", async () => {
    let persisted = {
      sessionGeneration: 1,
      room: { roomId: "NFZD39" } as { roomId: string } | null,
      markPrices: { SOL: 61.25 } as Record<string, number>,
    };

    const store = new SerializedStateStore<typeof persisted>({
      async load() {
        await new Promise((r) => setTimeout(r, 8));
        return { ...persisted, markPrices: { ...persisted.markPrices } };
      },
      async save(next) {
        await new Promise((r) => setTimeout(r, 8));
        persisted = next;
      },
    });

    // Fire concurrent leave + multiple in-flight gen=1 mark price ticks simultaneously
    const leaveTask = store.update((prev) => ({
      ...prev,
      sessionGeneration: prev.sessionGeneration + 1,
      room: null,
    }));

    const staleTick1 = store.update((prev) => {
      if (!prev.room || !isMatchingGeneration(1, prev.sessionGeneration)) return prev;
      return { ...prev, markPrices: { ...prev.markPrices, SOL: 62.0 } };
    });

    const staleTick2 = store.update((prev) => {
      if (!prev.room || !isMatchingGeneration(1, prev.sessionGeneration)) return prev;
      return { ...prev, markPrices: { ...prev.markPrices, SOL: 62.5 } };
    });

    await Promise.all([leaveTask, staleTick1, staleTick2]);

    const finalState = await store.read();
    expect(finalState.room).toBeNull();
    expect(finalState.sessionGeneration).toBe(2);
    expect(finalState.markPrices.SOL).toBe(61.25);
  });

  it("enforces monotonic stateVersion and sessionGeneration across multiple open UI windows", () => {
    const joined = makeSnapshot(10, 1, true);
    const left = makeSnapshot(11, 2, false);
    const stalePriceTick = makeSnapshot(9, 1, true);
    const staleHighVersionOldGen = makeSnapshot(99, 1, true);

    expect(shouldApplySnapshot(null, joined)).toBe(true);
    expect(shouldApplySnapshot(joined, stalePriceTick)).toBe(false);
    expect(shouldApplySnapshot(joined, left)).toBe(true);
    // Even an older generation with a higher version cannot overwrite a newer leave generation
    expect(shouldApplySnapshot(left, staleHighVersionOldGen)).toBe(false);
    expect(shouldApplySnapshot(left, makeSnapshot(12, 2, false))).toBe(true);
  });

  it("isolates global room session errors strictly to room lifecycle messages", () => {
    expect(shouldPersistErrorToRoomSession("START_ROOM")).toBe(true);
    expect(shouldPersistErrorToRoomSession("JOIN_ROOM")).toBe(true);
    expect(shouldPersistErrorToRoomSession("LEAVE_ROOM")).toBe(true);
    expect(shouldPersistErrorToRoomSession("END_ROOM")).toBe(true);

    expect(shouldPersistErrorToRoomSession("JUPITER_QUOTE_5M_ORDER")).toBe(false);
    expect(shouldPersistErrorToRoomSession("JUPITER_PLACE_5M_BET")).toBe(false);
    expect(shouldPersistErrorToRoomSession("PHOENIX_EXECUTE_PIP_ORDER")).toBe(false);
    expect(shouldPersistErrorToRoomSession("PHOENIX_FETCH_COLLATERAL")).toBe(false);
  });
});
