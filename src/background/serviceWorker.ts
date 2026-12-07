import type {
  BackgroundResponse,
  BackgroundToOffscreenMessage,
  BackgroundToUiMessage,
  OffscreenToBackgroundMessage,
  OrderPrefillRequest,
  UiToBackgroundMessage,
} from "../shared/extensionMessages";
import { javaHashCode } from "../shared/identicon";
import { parseRoomInvite } from "../shared/roomInvite";
import {
  applyRoomSocketEvent,
  createInitialRoomState,
  normalizeBaseSymbol,
} from "../shared/roomReducer";
import {
  DEFAULT_PREFERENCES,
  type ActiveRoomState,
  type ExtensionStateSnapshot,
  type RoomSocketEvent,
  type UserPreferences,
  type VoiceStateSnapshot,
} from "../shared/roomTypes";
import { phoenixSiteAdapter } from "../venues/phoenix/phoenixAdapter";
import { fetchPhoenixCandles } from "../venues/phoenix/phoenixApi";
import {
  createRoomApi,
  endRoomApi,
  joinRoomApi,
  leaveRoomApi,
  requestVoiceTokenApi,
} from "./roomApi";
import { isMatchingGeneration, SerializedStateStore } from "./stateStore";

const STORAGE_PREFS_KEY = "calovan_prefs_v1";
const STORAGE_INSTALL_KEY = "calovan_install_id_v1";
const STORAGE_SESSION_STATE_KEY = "calovan_session_state_v1";
const VOICE_REFRESH_ALARM = "calovan_voice_refresh";
const OFFSCREEN_URL = "offscreen.html";

const DEFAULT_VOICE_STATE: VoiceStateSnapshot = {
  status: "IDLE",
  micMuted: true,
  error: null,
  activeSpeakerId: null,
  unmutedParticipantIds: [],
};

// Ephemeral connection registry (rebuilt whenever UI/tabs reconnect)
const uiPorts = new Set<chrome.runtime.Port>();
let offscreenCreatePromise: Promise<void> | null = null;
const reactionTimers = new Map<string, ReturnType<typeof setTimeout>>();

interface PersistedSessionState {
  stateVersion: number;
  sessionGeneration: number;
  room: ActiveRoomState | null;
  busy: boolean;
  error: string | null;
  voice: VoiceStateSnapshot;
  markPrices: Record<string, number>;
  lastPrefillNotice: string | null;
  pendingUnmuteAfterPermission: boolean;
}

const DEFAULT_SESSION_STATE: PersistedSessionState = {
  stateVersion: 0,
  sessionGeneration: 0,
  room: null,
  busy: false,
  error: null,
  voice: DEFAULT_VOICE_STATE,
  markPrices: {},
  lastPrefillNotice: null,
  pendingUnmuteAfterPermission: false,
};

const sessionStore = new SerializedStateStore<PersistedSessionState>({
  async load() {
    const stored = await chrome.storage.session.get(STORAGE_SESSION_STATE_KEY);
    const raw = stored[STORAGE_SESSION_STATE_KEY] as Partial<PersistedSessionState> | undefined;
    return {
      ...DEFAULT_SESSION_STATE,
      ...raw,
      voice: { ...DEFAULT_VOICE_STATE, ...(raw?.voice ?? {}) },
      markPrices: { ...(raw?.markPrices ?? {}) },
    };
  },
  async save(next) {
    await chrome.storage.session.set({ [STORAGE_SESSION_STATE_KEY]: next });
  },
});

const prefsStore = new SerializedStateStore<UserPreferences>({
  async load() {
    const stored = await chrome.storage.local.get(STORAGE_PREFS_KEY);
    return {
      ...DEFAULT_PREFERENCES,
      ...(stored[STORAGE_PREFS_KEY] as Partial<UserPreferences> | undefined),
    };
  },
  async save(next) {
    await chrome.storage.local.set({ [STORAGE_PREFS_KEY]: next });
  },
});

async function getInstallId(): Promise<string> {
  const stored = await chrome.storage.local.get(STORAGE_INSTALL_KEY);
  const existing = stored[STORAGE_INSTALL_KEY];
  if (typeof existing === "string" && existing.length >= 6) return existing;
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  const fresh = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  await chrome.storage.local.set({ [STORAGE_INSTALL_KEY]: fresh });
  return fresh;
}

function getPreferences(): Promise<UserPreferences> {
  return prefsStore.read();
}

function savePreferences(patch: Partial<UserPreferences>): Promise<UserPreferences> {
  return prefsStore.update((prev) => ({ ...prev, ...patch }));
}

function getSessionState(): Promise<PersistedSessionState> {
  return sessionStore.read();
}

function toSnapshot(
  session: PersistedSessionState,
  preferences: UserPreferences,
): ExtensionStateSnapshot {
  return {
    stateVersion: session.stateVersion,
    sessionGeneration: session.sessionGeneration,
    room: session.room,
    busy: session.busy,
    error: session.error,
    voice: session.voice,
    preferences,
    markPrices: session.markPrices,
    lastPrefillNotice: session.lastPrefillNotice,
  };
}

async function updateSessionState(
  updater: (prev: PersistedSessionState) => PersistedSessionState | null,
  options: { pushToTabs?: boolean } = {},
): Promise<ExtensionStateSnapshot> {
  let changed = false;
  const next = await sessionStore.update((prev) => {
    const candidate = updater(prev);
    if (!candidate || candidate === prev) return prev;
    changed = true;
    return {
      ...candidate,
      stateVersion: prev.stateVersion + 1,
    };
  });

  const prefs = await getPreferences();
  const snapshot = toSnapshot(next, prefs);
  if (changed) {
    await updateActionBadge(next.room);
    broadcastToUis({ type: "STATE_SNAPSHOT", state: snapshot }, options.pushToTabs ?? false);
  }
  return snapshot;
}

async function getFullSnapshot(): Promise<ExtensionStateSnapshot> {
  const [session, preferences] = await Promise.all([getSessionState(), getPreferences()]);
  return toSnapshot(session, preferences);
}

async function updateActionBadge(room: ActiveRoomState | null): Promise<void> {
  try {
    if (room) {
      await chrome.action.setBadgeText({ text: room.connected ? "LIVE" : "…" });
      await chrome.action.setBadgeBackgroundColor({
        color: room.connected ? "#C4F564" : "#3A3A3A",
      });
    } else {
      await chrome.action.setBadgeText({ text: "" });
    }
  } catch {
    // Ignore badge failures in restricted environments
  }
}

function broadcastToUis(msg: BackgroundToUiMessage, pushToPhoenixTabs = false): void {
  for (const port of Array.from(uiPorts)) {
    try {
      port.postMessage(msg);
    } catch {
      uiPorts.delete(port);
    }
  }

  if (pushToPhoenixTabs) {
    // Ensure every open phoenix.trade tab across all Chrome windows stays synced even if a port was reconnecting
    void chrome.tabs
      .query({ url: ["https://www.phoenix.trade/*", "https://phoenix.trade/*"] })
      .then((tabs) => {
        for (const tab of tabs) {
          if (tab.id === undefined) continue;
          void chrome.tabs.sendMessage(tab.id, msg).catch(() => {});
        }
      })
      .catch(() => {});
  }
}

async function ensureOffscreenDocument(): Promise<void> {
  const existingContexts = await chrome.runtime.getContexts({
    contextTypes: [chrome.runtime.ContextType.OFFSCREEN_DOCUMENT],
  });
  if (existingContexts.length > 0) return;
  if (offscreenCreatePromise) {
    await offscreenCreatePromise;
    return;
  }
  offscreenCreatePromise = chrome.offscreen
    .createDocument({
      url: OFFSCREEN_URL,
      reasons: [
        chrome.offscreen.Reason.USER_MEDIA,
        chrome.offscreen.Reason.AUDIO_PLAYBACK,
        chrome.offscreen.Reason.WEB_RTC,
      ],
      justification:
        "Maintain live Calovan room WebSocket, Phoenix market stream, and Cloudflare RealtimeKit voice audio across Phoenix market navigations.",
    })
    .finally(() => {
      offscreenCreatePromise = null;
    });
  await offscreenCreatePromise;
}

async function sendToOffscreen(msg: BackgroundToOffscreenMessage): Promise<void> {
  await ensureOffscreenDocument();
  await chrome.runtime.sendMessage(msg).catch(() => {});
}

async function resolveParticipantId(prefs: UserPreferences): Promise<string> {
  const install = (await getInstallId()).slice(0, 8);
  const baseRaw = prefs.walletAddress.trim() || `trader-${install}`;
  const cleanBase = baseRaw.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 96);
  return `${cleanBase}:${install}`.slice(0, 120);
}

async function connectRoomVoice(
  roomId: string,
  participantToken: string,
  sessionGeneration: number,
  startMuted: boolean,
): Promise<void> {
  const prefs = await getPreferences();
  try {
    const issued = await requestVoiceTokenApi(prefs.roomBaseUrl, roomId, participantToken);
    // Abort if the user already left/ended or switched rooms while the token request was in flight
    const latest = await getSessionState();
    if (!latest.room || !isMatchingGeneration(sessionGeneration, latest.sessionGeneration)) {
      return;
    }

    await sendToOffscreen({
      type: "OFFSCREEN_VOICE_CONNECT",
      sessionGeneration,
      authToken: issued.token,
      startMuted,
    });
    const expiresAtMs = Date.parse(issued.expiresOn);
    const delayMinutes = Number.isFinite(expiresAtMs)
      ? Math.max(1, Math.min(12, (expiresAtMs - Date.now() - 120_000) / 60_000))
      : 12;
    await chrome.alarms.create(VOICE_REFRESH_ALARM, { delayInMinutes: delayMinutes });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Room audio unavailable.";
    await updateSessionState((prev) => {
      if (!prev.room || !isMatchingGeneration(sessionGeneration, prev.sessionGeneration)) {
        return null;
      }
      return {
        ...prev,
        voice: { ...prev.voice, status: "ERROR", micMuted: true, error: message },
      };
    });
  }
}

async function navigateActivePhoenixTab(symbol: string): Promise<void> {
  const targetUrl = phoenixSiteAdapter.buildMarketUrl(symbol);
  const tabs = await chrome.tabs.query({
    url: ["https://www.phoenix.trade/*", "https://phoenix.trade/*"],
  });
  const activePhoenix = tabs.find((t) => t.active) ?? tabs[0];
  if (activePhoenix?.id !== undefined) {
    const currentCtx = activePhoenix.url
      ? phoenixSiteAdapter.parseMarketFromUrl(activePhoenix.url)
      : null;
    if (currentCtx?.marketSymbol === normalizeBaseSymbol(symbol)) return;
    await chrome.tabs.update(activePhoenix.id, { url: targetUrl, active: true });
  } else {
    await chrome.tabs.create({ url: targetUrl });
  }
}

async function handleStartOrJoinSuccess(
  joined: Awaited<ReturnType<typeof createRoomApi>>,
  prefs: UserPreferences,
  shouldNavigateToRoomMarket: boolean,
): Promise<ExtensionStateSnapshot> {
  const initialRoom = createInitialRoomState(joined);
  const snap = await updateSessionState(
    (prev) => ({
      ...prev,
      sessionGeneration: prev.sessionGeneration + 1,
      room: initialRoom,
      busy: false,
      error: null,
      voice: DEFAULT_VOICE_STATE,
      pendingUnmuteAfterPermission: false,
    }),
    { pushToTabs: true },
  );

  await sendToOffscreen({
    type: "OFFSCREEN_CONNECT_ROOM",
    sessionGeneration: snap.sessionGeneration,
    roomBaseUrl: prefs.roomBaseUrl,
    roomId: initialRoom.roomId,
    participantId: initialRoom.participantId,
    participantToken: initialRoom.participantToken,
    marketSymbol: initialRoom.marketSymbol,
    walletAddress: prefs.walletAddress,
    sharePosition: prefs.sharePosition,
    hidePositionSize: prefs.hidePositionSize,
  });

  if (shouldNavigateToRoomMarket) {
    await navigateActivePhoenixTab(initialRoom.marketSymbol);
  }

  // Auto-connect voice listen-only (matches Calovan Mobile's connectVoiceListenOnly)
  void connectRoomVoice(
    initialRoom.roomId,
    initialRoom.participantToken,
    snap.sessionGeneration,
    true,
  );
  return snap;
}

/**
 * Atomically tears down the active room FIRST (bumping sessionGeneration so no in-flight
 * price tick, voice state, or WS event can resurrect it), then disconnects offscreen asynchronously.
 */
async function teardownRoom(
  notice: string | null,
  expectedGeneration?: number,
): Promise<{ snapshot: ExtensionStateSnapshot; clearedRoom: ActiveRoomState | null }> {
  let clearedRoom: ActiveRoomState | null = null;

  const snapshot = await updateSessionState(
    (prev) => {
      if (
        expectedGeneration !== undefined &&
        !isMatchingGeneration(expectedGeneration, prev.sessionGeneration)
      ) {
        return null;
      }
      if (!prev.room && !prev.busy && prev.error === notice) {
        return null;
      }
      clearedRoom = prev.room;
      return {
        ...prev,
        sessionGeneration: prev.sessionGeneration + 1,
        room: null,
        busy: false,
        error: notice,
        voice: DEFAULT_VOICE_STATE,
        pendingUnmuteAfterPermission: false,
      };
    },
    { pushToTabs: true },
  );

  // Clear timers, alarms, and disconnect offscreen cleanly after authoritative state is already committed
  void chrome.alarms.clear(VOICE_REFRESH_ALARM).catch(() => {});
  for (const timer of reactionTimers.values()) clearTimeout(timer);
  reactionTimers.clear();

  void (async () => {
    try {
      const contexts = await chrome.runtime.getContexts({
        contextTypes: [chrome.runtime.ContextType.OFFSCREEN_DOCUMENT],
      });
      if (contexts.length > 0) {
        await chrome.runtime.sendMessage({
          type: "OFFSCREEN_DISCONNECT_ROOM",
          sessionGeneration: snapshot.sessionGeneration,
        } satisfies BackgroundToOffscreenMessage);
      }
    } catch {
      // Offscreen already closed
    }
  })();

  return { snapshot, clearedRoom };
}

async function handleOffscreenEvent(msg: OffscreenToBackgroundMessage): Promise<void> {
  switch (msg.type) {
    case "OFFSCREEN_READY": {
      // Self-heal if Chrome restarted the offscreen document while a room is still active
      const session = await getSessionState();
      if (session.room) {
        const prefs = await getPreferences();
        await sendToOffscreen({
          type: "OFFSCREEN_CONNECT_ROOM",
          sessionGeneration: session.sessionGeneration,
          roomBaseUrl: prefs.roomBaseUrl,
          roomId: session.room.roomId,
          participantId: session.room.participantId,
          participantToken: session.room.participantToken,
          marketSymbol: session.room.marketSymbol,
          walletAddress: prefs.walletAddress,
          sharePosition: prefs.sharePosition,
          hidePositionSize: prefs.hidePositionSize,
        });
      }
      return;
    }

    case "OFFSCREEN_ROOM_CONNECTED":
      await updateSessionState((prev) => {
        if (!prev.room || !isMatchingGeneration(msg.sessionGeneration, prev.sessionGeneration)) {
          return null;
        }
        if (prev.room.connected === msg.connected) return null;
        return { ...prev, room: { ...prev.room, connected: msg.connected } };
      });
      return;

    case "OFFSCREEN_ROOM_CLOSED": {
      const reasonText =
        msg.reason === "room_ended"
          ? "This live room has ended."
          : msg.reason === "kicked"
            ? "You were removed from the room by the host."
            : msg.reason === "unauthorized"
              ? "Your room session expired."
              : null;
      await teardownRoom(reasonText, msg.sessionGeneration);
      return;
    }

    case "OFFSCREEN_ROOM_EVENT": {
      const event = msg.event as RoomSocketEvent;
      if (!event || typeof event.type !== "string") return;
      if (event.type === "room_ended") {
        await teardownRoom("This live room has ended.", msg.sessionGeneration);
        return;
      }

      const snap = await updateSessionState(
        (prev) => {
          if (!prev.room || !isMatchingGeneration(msg.sessionGeneration, prev.sessionGeneration)) {
            return null;
          }
          const nextRoom = applyRoomSocketEvent(prev.room, event);
          return { ...prev, room: nextRoom };
        },
        { pushToTabs: event.type === "market_changed" || event.type === "snapshot" },
      );

      if (
        event.type === "market_changed" &&
        snap.room &&
        isMatchingGeneration(msg.sessionGeneration, snap.sessionGeneration) &&
        snap.preferences.autoFollowMarket
      ) {
        await navigateActivePhoenixTab(snap.room.marketSymbol);
      }

      if (event.type === "reaction_added") {
        const reactionId = event.reaction.id;
        const gen = msg.sessionGeneration;
        const timer = setTimeout(() => {
          reactionTimers.delete(reactionId);
          void updateSessionState((prev) => {
            if (!prev.room || !isMatchingGeneration(gen, prev.sessionGeneration)) return null;
            return {
              ...prev,
              room: {
                ...prev.room,
                reactions: prev.room.reactions.filter((r) => r.id !== reactionId),
              },
            };
          });
        }, 3_500);
        reactionTimers.set(reactionId, timer);
      }

      if (event.type === "trade_callout") {
        const calloutId = event.callout.id;
        const gen = msg.sessionGeneration;
        setTimeout(() => {
          void updateSessionState((prev) => {
            if (
              !prev.room ||
              !isMatchingGeneration(gen, prev.sessionGeneration) ||
              prev.room.activeCalloutBanner?.id !== calloutId
            ) {
              return null;
            }
            return { ...prev, room: { ...prev.room, activeCalloutBanner: null } };
          });
        }, 7_000);
      }
      return;
    }

    case "OFFSCREEN_VOICE_STATE":
      await updateSessionState((prev) => {
        if (!prev.room || !isMatchingGeneration(msg.sessionGeneration, prev.sessionGeneration)) {
          return null;
        }
        return { ...prev, voice: msg.voice };
      });
      return;

    case "OFFSCREEN_VOICE_NEEDS_MIC_PERMISSION": {
      const snap = await updateSessionState((prev) => {
        if (!prev.room || !isMatchingGeneration(msg.sessionGeneration, prev.sessionGeneration)) {
          return null;
        }
        return {
          ...prev,
          pendingUnmuteAfterPermission: true,
          voice: {
            ...prev.voice,
            micMuted: true,
            error: "Allow microphone access in the opened tab to speak.",
          },
        };
      });
      if (snap.room && isMatchingGeneration(msg.sessionGeneration, snap.sessionGeneration)) {
        await chrome.tabs.create({ url: chrome.runtime.getURL("mic-permission.html") });
      }
      return;
    }

    case "OFFSCREEN_MARK_PRICES":
      await updateSessionState((prev) => {
        if (!prev.room || !isMatchingGeneration(msg.sessionGeneration, prev.sessionGeneration)) {
          return null;
        }
        return {
          ...prev,
          markPrices: { ...prev.markPrices, ...msg.mids },
        };
      });
      return;

    case "OFFSCREEN_CANDLE_TICK":
      broadcastToUis({
        type: "CANDLE_TICK",
        symbol: msg.symbol,
        timeframe: msg.timeframe,
        candle: msg.candle,
      });
      return;
  }
}

async function applySetupToActivePhoenixTab(prefill: OrderPrefillRequest): Promise<void> {
  const symbol = normalizeBaseSymbol(prefill.marketId);
  const tabs = await chrome.tabs.query({
    url: ["https://www.phoenix.trade/*", "https://phoenix.trade/*"],
  });
  const targetTab = tabs.find((t) => t.active) ?? tabs[0];
  if (!targetTab?.id) {
    await chrome.tabs.create({ url: phoenixSiteAdapter.buildMarketUrl(symbol) });
    return;
  }
  const currentCtx = targetTab.url ? phoenixSiteAdapter.parseMarketFromUrl(targetTab.url) : null;
  if (!currentCtx || currentCtx.marketSymbol !== symbol) {
    await chrome.tabs.update(targetTab.id, {
      url: phoenixSiteAdapter.buildMarketUrl(symbol),
      active: true,
    });
    await new Promise((r) => setTimeout(r, 1_400));
  }
  try {
    await chrome.tabs.sendMessage(targetTab.id, {
      type: "PREFILL_ORDER_FORM",
      prefill,
    } satisfies BackgroundToUiMessage);
  } catch {
    // Content script may still be initializing
  }
}

// --- Top-level synchronous MV3 event listener registration ---

chrome.runtime.onInstalled.addListener(async () => {
  await getInstallId();
  const state = await getSessionState();
  await updateActionBadge(state.room);
});

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name !== VOICE_REFRESH_ALARM) return;
  const session = await getSessionState();
  if (!session.room) return;
  await connectRoomVoice(
    session.room.roomId,
    session.room.participantToken,
    session.sessionGeneration,
    session.voice.micMuted,
  );
});

chrome.runtime.onConnect.addListener((port) => {
  uiPorts.add(port);
  void getFullSnapshot().then((state) => {
    try {
      port.postMessage({ type: "STATE_SNAPSHOT", state } satisfies BackgroundToUiMessage);
    } catch {
      uiPorts.delete(port);
    }
  });
  port.onDisconnect.addListener(() => {
    uiPorts.delete(port);
  });
});

chrome.tabs.onUpdated.addListener(async (_tabId, changeInfo, tab) => {
  // Only react to explicit URL navigations on an active tab so background tabs in other windows never hijack the room
  if (!changeInfo.url || !tab.active) return;
  const marketCtx = phoenixSiteAdapter.parseMarketFromUrl(changeInfo.url);
  if (!marketCtx) return;

  const session = await getSessionState();
  if (!session.room || !session.room.isHost) return;
  if (normalizeBaseSymbol(session.room.marketSymbol) === marketCtx.marketSymbol) return;

  const gen = session.sessionGeneration;
  await sendToOffscreen({
    type: "OFFSCREEN_SEND_COMMAND",
    command: {
      type: "switch_market",
      marketId: marketCtx.marketId,
      marketSymbol: marketCtx.marketSymbol,
      timeframe: session.room.viewport.timeframe,
    },
  });
  await updateSessionState(
    (prev) => {
      if (!prev.room || !isMatchingGeneration(gen, prev.sessionGeneration)) return null;
      return {
        ...prev,
        room: {
          ...prev.room,
          marketId: marketCtx.marketId,
          marketSymbol: marketCtx.marketSymbol,
          drawings: [],
          positions: [],
          notice: `Moved room to ${marketCtx.marketSymbol}.`,
        },
      };
    },
    { pushToTabs: true },
  );
  const prefs = await getPreferences();
  await sendToOffscreen({
    type: "OFFSCREEN_UPDATE_PHOENIX_CONTEXT",
    sessionGeneration: gen,
    marketSymbol: marketCtx.marketSymbol,
    walletAddress: prefs.walletAddress,
    sharePosition: prefs.sharePosition,
    hidePositionSize: prefs.hidePositionSize,
  });
});

chrome.runtime.onMessage.addListener(
  (
    rawMsg: UiToBackgroundMessage | OffscreenToBackgroundMessage,
    sender,
    sendResponse: (res: BackgroundResponse) => void,
  ) => {
    if (!rawMsg || typeof rawMsg.type !== "string") return;

    if (rawMsg.type.startsWith("OFFSCREEN_")) {
      (async () => {
        await handleOffscreenEvent(rawMsg as OffscreenToBackgroundMessage);
        sendResponse({ ok: true });
      })();
      return true;
    }

    const msg = rawMsg as UiToBackgroundMessage;

    if (msg.type === "OPEN_SIDE_PANEL") {
      const winId = sender.tab?.windowId;
      (async () => {
        try {
          if (winId !== undefined) {
            await chrome.sidePanel.open({ windowId: winId });
          } else {
            const win = await chrome.windows.getLastFocused();
            if (win.id !== undefined) await chrome.sidePanel.open({ windowId: win.id });
          }
          sendResponse({ ok: true });
        } catch (err) {
          sendResponse({
            ok: false,
            error: err instanceof Error ? err.message : "Could not open side panel.",
          });
        }
      })();
      return true;
    }

    (async () => {
      try {
        switch (msg.type) {
          case "GET_STATE": {
            const state = await getFullSnapshot();
            sendResponse({ ok: true, state });
            return;
          }

          case "START_ROOM": {
            const prefs = await getPreferences();
            const { clearedRoom } = await teardownRoom(null);
            if (clearedRoom) {
              void leaveRoomApi(
                prefs.roomBaseUrl,
                clearedRoom.roomId,
                clearedRoom.participantToken,
              ).catch(() => {});
            }
            const busySnap = await updateSessionState((prev) => ({
              ...prev,
              busy: true,
              error: null,
            }));
            const startGen = busySnap.sessionGeneration;
            const participantId = await resolveParticipantId(prefs);
            const joined = await createRoomApi({
              baseUrl: prefs.roomBaseUrl,
              marketId: normalizeBaseSymbol(msg.marketId) || msg.marketId,
              marketSymbol: normalizeBaseSymbol(msg.marketSymbol) || msg.marketSymbol,
              participantId,
              avatarSeed: javaHashCode(participantId),
              displayName: prefs.displayName,
              venue: msg.venueId || "phoenix",
              timeframe: msg.timeframe ?? "FIVE_MINUTES",
            });
            // If another action superseded this start while HTTP was in-flight, abort cleanly
            const latest = await getSessionState();
            if (!isMatchingGeneration(startGen, latest.sessionGeneration)) {
              void leaveRoomApi(prefs.roomBaseUrl, joined.roomId, joined.participantToken).catch(
                () => {},
              );
              sendResponse({ ok: true, state: await getFullSnapshot() });
              return;
            }
            const state = await handleStartOrJoinSuccess(joined, prefs, false);
            sendResponse({ ok: true, state });
            return;
          }

          case "JOIN_ROOM": {
            const invite = parseRoomInvite(msg.rawInvite);
            if (!invite) {
              const state = await updateSessionState((prev) => ({
                ...prev,
                busy: false,
                error: "Enter a valid 6-character room code or invite link.",
              }));
              sendResponse({ ok: false, error: "Invalid room code or invite link.", state } as BackgroundResponse);
              return;
            }
            const prefs = await getPreferences();
            const current = (await getSessionState()).room;
            if (current && current.roomId.toUpperCase() === invite.roomId.toUpperCase()) {
              const state = await getFullSnapshot();
              sendResponse({ ok: true, state });
              return;
            }
            if (current) {
              const { clearedRoom } = await teardownRoom(null);
              if (clearedRoom) {
                void leaveRoomApi(
                  prefs.roomBaseUrl,
                  clearedRoom.roomId,
                  clearedRoom.participantToken,
                ).catch(() => {});
              }
            }
            const busySnap = await updateSessionState((prev) => ({
              ...prev,
              busy: true,
              error: null,
            }));
            const joinGen = busySnap.sessionGeneration;
            const participantId = await resolveParticipantId(prefs);
            const joined = await joinRoomApi({
              baseUrl: prefs.roomBaseUrl,
              roomId: invite.roomId,
              participantId,
              avatarSeed: javaHashCode(participantId),
              displayName: prefs.displayName,
              venue: msg.venueId || "phoenix",
            });
            const latest = await getSessionState();
            if (!isMatchingGeneration(joinGen, latest.sessionGeneration)) {
              void leaveRoomApi(prefs.roomBaseUrl, joined.roomId, joined.participantToken).catch(
                () => {},
              );
              sendResponse({ ok: true, state: await getFullSnapshot() });
              return;
            }
            const state = await handleStartOrJoinSuccess(joined, prefs, true);
            sendResponse({ ok: true, state });
            return;
          }

          case "LEAVE_ROOM": {
            const prefs = await getPreferences();
            const { snapshot, clearedRoom } = await teardownRoom(null);
            if (clearedRoom) {
              void leaveRoomApi(
                prefs.roomBaseUrl,
                clearedRoom.roomId,
                clearedRoom.participantToken,
              ).catch(() => {});
            }
            sendResponse({ ok: true, state: snapshot });
            return;
          }

          case "END_ROOM": {
            const prefs = await getPreferences();
            const { snapshot, clearedRoom } = await teardownRoom(null);
            if (clearedRoom) {
              if (clearedRoom.isHost) {
                void endRoomApi(
                  prefs.roomBaseUrl,
                  clearedRoom.roomId,
                  clearedRoom.participantToken,
                ).catch(() => {});
              } else {
                void leaveRoomApi(
                  prefs.roomBaseUrl,
                  clearedRoom.roomId,
                  clearedRoom.participantToken,
                ).catch(() => {});
              }
            }
            sendResponse({ ok: true, state: snapshot });
            return;
          }

          case "SEND_ROOM_COMMAND": {
            await sendToOffscreen({ type: "OFFSCREEN_SEND_COMMAND", command: msg.command });
            sendResponse({ ok: true });
            return;
          }

          case "SEND_REACTION": {
            await sendToOffscreen({
              type: "OFFSCREEN_SEND_COMMAND",
              command: { type: "react", kind: msg.kind, drawingId: msg.drawingId },
            });
            sendResponse({ ok: true });
            return;
          }

          case "UPSERT_DRAWING": {
            const state = await updateSessionState((prev) => {
              if (!prev.room) return null;
              const idx = prev.room.drawings.findIndex((d) => d.id === msg.drawing.id);
              const nextDrawings =
                idx >= 0
                  ? prev.room.drawings.map((d) => (d.id === msg.drawing.id ? msg.drawing : d))
                  : [...prev.room.drawings, msg.drawing];
              return { ...prev, room: { ...prev.room, drawings: nextDrawings } };
            });
            if (!state.room) {
              sendResponse({ ok: false, error: "Not in a room." });
              return;
            }
            await sendToOffscreen({
              type: "OFFSCREEN_SEND_COMMAND",
              command: { type: "upsert_drawing", drawing: msg.drawing },
            });
            sendResponse({ ok: true, state });
            return;
          }

          case "REMOVE_DRAWING": {
            const state = await updateSessionState((prev) => {
              if (!prev.room) return null;
              return {
                ...prev,
                room: {
                  ...prev.room,
                  drawings: prev.room.drawings.filter((d) => d.id !== msg.drawingId),
                },
              };
            });
            await sendToOffscreen({
              type: "OFFSCREEN_SEND_COMMAND",
              command: { type: "remove_drawing", drawingId: msg.drawingId },
            });
            sendResponse({ ok: true, state });
            return;
          }

          case "SET_FOLLOW_PRESENTER": {
            const state = await updateSessionState(
              (prev) =>
                prev.room
                  ? {
                      ...prev,
                      room: { ...prev.room, followingPresenter: msg.following },
                    }
                  : null,
              { pushToTabs: true },
            );
            sendResponse({ ok: true, state });
            return;
          }

          case "UPDATE_PREFERENCES": {
            const nextPrefs = await savePreferences(msg.patch);
            const session = await getSessionState();
            if (session.room) {
              if (msg.patch.displayName !== undefined) {
                await sendToOffscreen({
                  type: "OFFSCREEN_SEND_COMMAND",
                  command: {
                    type: "update_profile",
                    displayName: nextPrefs.displayName.trim() || null,
                  },
                });
              }
              await sendToOffscreen({
                type: "OFFSCREEN_UPDATE_PHOENIX_CONTEXT",
                sessionGeneration: session.sessionGeneration,
                marketSymbol: session.room.marketSymbol,
                walletAddress: nextPrefs.walletAddress,
                sharePosition: nextPrefs.sharePosition,
                hidePositionSize: nextPrefs.hidePositionSize,
              });
            }
            const state = await updateSessionState((prev) => ({ ...prev }), { pushToTabs: true });
            sendResponse({ ok: true, state });
            return;
          }

          case "LINK_WALLET": {
            const nextPrefs = await savePreferences({ walletAddress: msg.walletAddress.trim() });
            const session = await getSessionState();
            if (session.room) {
              await sendToOffscreen({
                type: "OFFSCREEN_UPDATE_PHOENIX_CONTEXT",
                sessionGeneration: session.sessionGeneration,
                marketSymbol: session.room.marketSymbol,
                walletAddress: nextPrefs.walletAddress,
                sharePosition: nextPrefs.sharePosition,
                hidePositionSize: nextPrefs.hidePositionSize,
              });
            }
            const state = await updateSessionState((prev) => ({ ...prev }), { pushToTabs: true });
            sendResponse({ ok: true, state });
            return;
          }

          case "TOGGLE_MIC": {
            const session = await getSessionState();
            if (!session.room) {
              sendResponse({ ok: false, error: "Join a room first." });
              return;
            }
            if (session.voice.status === "CONNECTED") {
              await sendToOffscreen({
                type: "OFFSCREEN_VOICE_SET_MUTED",
                muted: !session.voice.micMuted,
              });
            } else if (session.voice.status !== "CONNECTING") {
              await connectRoomVoice(
                session.room.roomId,
                session.room.participantToken,
                session.sessionGeneration,
                false,
              );
            }
            sendResponse({ ok: true });
            return;
          }

          case "MIC_PERMISSION_GRANTED": {
            const session = await getSessionState();
            if (session.room) {
              if (session.voice.status === "CONNECTED") {
                await sendToOffscreen({ type: "OFFSCREEN_VOICE_SET_MUTED", muted: false });
              } else {
                await connectRoomVoice(
                  session.room.roomId,
                  session.room.participantToken,
                  session.sessionGeneration,
                  false,
                );
              }
            }
            const state = await updateSessionState(
              (prev) => ({
                ...prev,
                pendingUnmuteAfterPermission: false,
                voice: { ...prev.voice, error: null },
              }),
              { pushToTabs: true },
            );
            sendResponse({ ok: true, state });
            return;
          }

          case "SWITCH_MARKET_FROM_HOST": {
            const session = await getSessionState();
            if (!session.room?.isHost) {
              sendResponse({ ok: false, error: "Only host can switch market." });
              return;
            }
            const cleanSymbol = normalizeBaseSymbol(msg.marketSymbol) || msg.marketSymbol;
            await sendToOffscreen({
              type: "OFFSCREEN_SEND_COMMAND",
              command: {
                type: "switch_market",
                marketId: cleanSymbol,
                marketSymbol: cleanSymbol,
                timeframe: session.room.viewport.timeframe,
              },
            });
            sendResponse({ ok: true });
            return;
          }

          case "FOLLOW_HOST_MARKET": {
            const session = await getSessionState();
            if (session.room) {
              await navigateActivePhoenixTab(session.room.marketSymbol);
            }
            sendResponse({ ok: true });
            return;
          }

          case "OPEN_PHOENIX_MARKET": {
            await navigateActivePhoenixTab(msg.symbol);
            sendResponse({ ok: true });
            return;
          }

          case "APPLY_SETUP_TO_TAB": {
            await applySetupToActivePhoenixTab(msg.prefill);
            sendResponse({ ok: true });
            return;
          }

          case "FETCH_CANDLES": {
            const candles = await fetchPhoenixCandles(msg.symbol, msg.timeframe, 140);
            sendResponse({ ok: true, candles });
            return;
          }

          case "CLEAR_ERROR": {
            const state = await updateSessionState(
              (prev) => ({ ...prev, error: null }),
              { pushToTabs: true },
            );
            sendResponse({ ok: true, state });
            return;
          }
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : "Unexpected extension error.";
        const state = await updateSessionState(
          (prev) => ({ ...prev, busy: false, error: message }),
          { pushToTabs: true },
        );
        sendResponse({ ok: false, error: message, state } as BackgroundResponse);
      }
    })();

    return true;
  },
);
