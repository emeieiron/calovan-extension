import {
  clearParticipantSpeaking,
  MIC_PERMISSION_REQUIRED_MESSAGE,
} from "../offscreen/voicePolicy";
import {
  ASSET_CATALOG_STORAGE_KEY,
  ASSET_CATALOG_TTL_MS,
  ASSET_MANIFEST_PATH,
  DEFAULT_EDGE_WORKER_URL,
  hasUntrustedAssetIcon,
  isTrustedAssetIconUrl,
  MAX_ASSET_ICON_BYTES,
  parseAssetManifest,
  type CachedAssetCatalog,
} from "../shared/assetCatalog";
import { base64ToBytes, bytesToBase64 } from "../shared/encoding";
import { CALOVAN_ROOM_BASE_URL, PHOENIX_URL_PATTERNS } from "../shared/endpoints";
import type {
  BackgroundResponse,
  BackgroundToOffscreenMessage,
  BackgroundToUiMessage,
  OffscreenCommandResponse,
  OffscreenToBackgroundMessage,
  OrderPrefillRequest,
  OrderPrefillResult,
  PendingCompanionSignRequest,
  PendingPasskeyAuthRequest,
  UiToBackgroundMessage,
} from "../shared/extensionMessages";
import { javaHashCode } from "../shared/identicon";
import { parseRoomInvite } from "../shared/roomInvite";
import {
  applyRoomSocketEvent,
  createInitialRoomState,
  normalizeBaseSymbol,
  shouldCloseRoomOnLeave,
} from "../shared/roomReducer";
import {
  DEFAULT_PIP_WALLET_STATUS,
  DEFAULT_PREFERENCES,
  type ActiveRoomState,
  type ExtensionStateSnapshot,
  type PipWalletStatusSnapshot,
  type RoomSocketEvent,
  type UserPreferences,
  type VoiceStateSnapshot,
} from "../shared/roomTypes";
import {
  STORAGE_INSTALL_KEY,
  STORAGE_PASSKEY_CHALLENGES_KEY,
  STORAGE_PIP_TRACKER_KEY,
  STORAGE_PREFS_KEY,
  STORAGE_SESSION_STATE_KEY,
} from "../shared/storageKeys";
import {
  buildJupiterClaimTransaction,
  buildJupiterOrder,
  executeJupiterSignedOrder,
  fetchJupiter5mRounds,
  fetchJupiterEvents,
  fetchJupiterPositions,
  fetchJupiterProfile,
  fetchJupiterTradingStatus,
  mergeJupiterProfiles,
} from "../venues/jupiter/jupiterPredictionApi";
import { phoenixSiteAdapter } from "../venues/phoenix/phoenixAdapter";
import { fetchPhoenixTraderCollateral, isValidSolanaAddress } from "../venues/phoenix/phoenixApi";
import {
  buildPhoenixDelegateTransaction,
  buildPhoenixPerpOrderTransaction,
} from "../venues/phoenix/phoenixTxBuilder";
import {
  fetchPhoenixOnChainDelegation,
  fetchSolAndUsdcBalances,
  sendSignedWireTransaction,
} from "../venues/solanaRpc";
import {
  buildSessionTopUpTransaction,
  buildSessionWithdrawTransaction,
} from "../venues/solanaTokenTxBuilder";
import {
  computePipWindowBounds,
  isInjectableWebUrl,
  isInternalExtensionUrl,
  PIP_FULL_HEIGHT,
  PIP_FULL_WIDTH,
  shouldAutoInjectFloatingOverlay,
  shouldAutoSnapOnPhoenixClose,
} from "./autoPipPolicy";
import {
  checkJupiterOrderGasReadiness,
  checkJupiterTopUpReadiness,
  checkJupiterWithdrawReadiness,
  checkPhoenixAuthorizationReadiness,
  DEFAULT_SESSION_TOPUP_SOL_GAS,
  MIN_OPTION2_SOL_GAS,
  resolveEffectivePhoenixOwner,
  resolveJupiterExecutionRoute,
  resolvePhoenixExecutionRoute,
} from "./hybridExecutionPolicy";
import {
  createOrImportPipWalletWithPasskey,
  exportPipWalletSecret,
  exportPipWalletSecretWithPasskey,
  getVaultUnlockMethod,
  lockPipWallet,
  parseSolanaSecretKey,
  readEncryptedVaultRecord,
  readUnlockedVaultSeed,
  signWireTransactionWithSeed,
  unlockPipWallet,
  unlockPipWalletWithPasskey,
  wipePipWallet,
} from "./pipWalletVault";
import {
  createRoomApi,
  endRoomApi,
  joinRoomApi,
  leaveRoomApi,
  requestVoiceTokenApi,
} from "./roomApi";
import {
  isExtensionPageSender,
  isHostedSignerSender,
  isOffscreenSender,
  isPasskeyAuthSender,
  isTrackedFloatingOverlaySender,
  isTrustedCalovanUiSender,
  sanitizePreferencePatch,
} from "./senderSecurity";
import {
  isMatchingGeneration,
  SerializedStateStore,
  shouldPersistErrorToRoomSession,
} from "./stateStore";

const VOICE_REFRESH_ALARM = "calovan_voice_refresh";
const OFFSCREEN_URL = "offscreen.html";
const PIP_PAGE_PATH = "pip.html";
const FLOATING_OVERLAY_SCRIPT_PATH = "floating-overlay.js";
const MIC_PERMISSION_PAGE_PATH = "mic-permission.html";
const PASSKEY_AUTH_PAGE_PATH = "passkey-auth.html";
const PASSKEY_CHALLENGE_TTL_MS = 2 * 60_000;
const PASSKEY_AUTH_REQ_TTL_MS = 5 * 60_000;

// Lock chrome.storage.session strictly to trusted extension contexts (never content scripts)
try {
  void chrome.storage.session
    ?.setAccessLevel?.({ accessLevel: "TRUSTED_CONTEXTS" })
    .catch(() => {});
} catch {}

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
let pipOpenPromise: Promise<void> | null = null;
let voiceConnectSeq = 0;
let lastVoiceSync = { generation: -1, seq: -1 };
const reactionTimers = new Map<string, ReturnType<typeof setTimeout>>();

interface CompanionSignOutcome {
  walletAddress?: string;
  signedTransactionBase64?: string;
  signature?: string;
  error?: string;
}

interface ActiveCompanionSignEntry {
  req: PendingCompanionSignRequest;
  windowId: number | null;
  resolve: (outcome: CompanionSignOutcome) => void;
  timer: ReturnType<typeof setTimeout>;
}

const pendingCompanionSigns = new Map<string, ActiveCompanionSignEntry>();
const ephemeralSignerWindowIds = new Set<number>();
const ephemeralSignerTabIds = new Set<number>();
let hostedSignerProbeCache: { origin: string; ok: boolean; checkedAtMs: number } | null = null;

const pendingPasskeyAuthRequests = new Map<string, PendingPasskeyAuthRequest>();

function prunePasskeyAuthRequests(): void {
  const now = Date.now();
  for (const [key, entry] of pendingPasskeyAuthRequests.entries()) {
    if (now - entry.createdAtMs > PASSKEY_AUTH_REQ_TTL_MS) {
      pendingPasskeyAuthRequests.delete(key);
    }
  }
}

async function storePasskeyChallenge(challengeB64: string): Promise<void> {
  const now = Date.now();
  const stored = await chrome.storage.session.get(STORAGE_PASSKEY_CHALLENGES_KEY);
  const existing =
    (stored[STORAGE_PASSKEY_CHALLENGES_KEY] as Record<string, number> | undefined) ?? {};
  const next: Record<string, number> = {};
  for (const [k, exp] of Object.entries(existing)) {
    if (typeof exp === "number" && exp > now) next[k] = exp;
  }
  next[challengeB64] = now + PASSKEY_CHALLENGE_TTL_MS;
  await chrome.storage.session.set({ [STORAGE_PASSKEY_CHALLENGES_KEY]: next });
}

async function consumePasskeyChallenge(challengeB64: string): Promise<Uint8Array> {
  const now = Date.now();
  const stored = await chrome.storage.session.get(STORAGE_PASSKEY_CHALLENGES_KEY);
  const existing =
    (stored[STORAGE_PASSKEY_CHALLENGES_KEY] as Record<string, number> | undefined) ?? {};
  const exp = existing[challengeB64];
  const next: Record<string, number> = {};
  for (const [k, v] of Object.entries(existing)) {
    if (k !== challengeB64 && typeof v === "number" && v > now) next[k] = v;
  }
  await chrome.storage.session.set({ [STORAGE_PASSKEY_CHALLENGES_KEY]: next });
  if (typeof exp !== "number" || exp <= now) {
    throw new Error("Passkey challenge expired. Please try again.");
  }
  return base64ToBytes(challengeB64);
}

async function clearPasskeyChallenges(): Promise<void> {
  await chrome.storage.session.remove(STORAGE_PASSKEY_CHALLENGES_KEY).catch(() => {});
}

interface PipTrackerState {
  phoenixTabs: Record<string, { symbol: string; windowId: number }>;
  activeTabByWindow: Record<
    string,
    { tabId: number; isPhoenix: boolean; isExtensionPage?: boolean; symbol?: string }
  >;
  floatingOverlayTabIds: number[];
  standalonePipWindowId: number | null;
  standalonePipAutoOpened: boolean;
  documentPipOpen: boolean;
  documentPipOwnerTabId: number | null;
  dismissedForVisit: boolean;
  lastPhoenixSymbol: string;
}

const DEFAULT_PIP_TRACKER: PipTrackerState = {
  phoenixTabs: {},
  activeTabByWindow: {},
  floatingOverlayTabIds: [],
  standalonePipWindowId: null,
  standalonePipAutoOpened: false,
  documentPipOpen: false,
  documentPipOwnerTabId: null,
  dismissedForVisit: false,
  lastPhoenixSymbol: "SOL",
};

const pipTrackerStore = new SerializedStateStore<PipTrackerState>({
  async load() {
    const stored = await chrome.storage.session.get(STORAGE_PIP_TRACKER_KEY);
    const raw = stored[STORAGE_PIP_TRACKER_KEY] as Partial<PipTrackerState> | undefined;
    return {
      ...DEFAULT_PIP_TRACKER,
      ...raw,
      phoenixTabs: { ...(raw?.phoenixTabs ?? {}) },
      activeTabByWindow: { ...(raw?.activeTabByWindow ?? {}) },
      floatingOverlayTabIds: Array.isArray(raw?.floatingOverlayTabIds)
        ? raw.floatingOverlayTabIds.filter((id): id is number => typeof id === "number")
        : [],
    };
  },
  async save(next) {
    await chrome.storage.session.set({ [STORAGE_PIP_TRACKER_KEY]: next });
  },
});

interface PersistedSessionState {
  stateVersion: number;
  sessionGeneration: number;
  room: ActiveRoomState | null;
  busy: boolean;
  error: string | null;
  voice: VoiceStateSnapshot;
  pipWallet: PipWalletStatusSnapshot;
  markPrices: Record<string, number>;
}

const DEFAULT_SESSION_STATE: PersistedSessionState = {
  stateVersion: 0,
  sessionGeneration: 0,
  room: null,
  busy: false,
  error: null,
  voice: DEFAULT_VOICE_STATE,
  pipWallet: DEFAULT_PIP_WALLET_STATUS,
  markPrices: {},
};

const sessionStore = new SerializedStateStore<PersistedSessionState>({
  async load() {
    const stored = await chrome.storage.session.get(STORAGE_SESSION_STATE_KEY);
    const raw = stored[STORAGE_SESSION_STATE_KEY] as Partial<PersistedSessionState> | undefined;
    return {
      ...DEFAULT_SESSION_STATE,
      ...raw,
      voice: { ...DEFAULT_VOICE_STATE, ...(raw?.voice ?? {}) },
      pipWallet: { ...DEFAULT_PIP_WALLET_STATUS, ...(raw?.pipWallet ?? {}) },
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
    pipWallet: session.pipWallet,
    markPrices: session.markPrices,
  };
}

async function updateSessionState(
  updater: (prev: PersistedSessionState) => PersistedSessionState | null,
  options: {
    pushToTabs?: boolean | ((prev: PersistedSessionState, next: PersistedSessionState) => boolean);
  } = {},
): Promise<ExtensionStateSnapshot> {
  let changed = false;
  let shouldPushToTabs = false;
  const next = await sessionStore.update((prev) => {
    const candidate = updater(prev);
    if (!candidate || candidate === prev) return prev;
    changed = true;
    shouldPushToTabs =
      typeof options.pushToTabs === "function"
        ? options.pushToTabs(prev, candidate)
        : Boolean(options.pushToTabs);
    return {
      ...candidate,
      stateVersion: prev.stateVersion + 1,
    };
  });

  const prefs = await getPreferences();
  const snapshot = toSnapshot(next, prefs);
  if (changed) {
    await updateActionBadge(next.room);
    broadcastToUis({ type: "STATE_SNAPSHOT", state: snapshot }, shouldPushToTabs);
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

async function sendToOffscreen(
  msg: BackgroundToOffscreenMessage,
): Promise<OffscreenCommandResponse | undefined> {
  await ensureOffscreenDocument();
  return (await chrome.runtime.sendMessage(msg).catch(() => undefined)) as
    OffscreenCommandResponse | undefined;
}

async function applyOffscreenVoiceState(
  sessionGeneration: number,
  voice: VoiceStateSnapshot,
  voiceSeq?: number,
  forcePushToTabs = false,
): Promise<ExtensionStateSnapshot | null> {
  if (voiceSeq !== undefined) {
    if (sessionGeneration === lastVoiceSync.generation && voiceSeq < lastVoiceSync.seq) {
      return null;
    }
    lastVoiceSync = { generation: sessionGeneration, seq: voiceSeq };
  }
  return updateSessionState(
    (prev) => {
      if (!prev.room || !isMatchingGeneration(sessionGeneration, prev.sessionGeneration)) {
        return null;
      }
      return { ...prev, voice };
    },
    {
      pushToTabs: (prev, next) =>
        forcePushToTabs ||
        prev.voice.status !== next.voice.status ||
        prev.voice.micMuted !== next.voice.micMuted ||
        prev.voice.error !== next.voice.error,
    },
  );
}

let micPermissionOpening = false;
let micPermissionGuardTimer: ReturnType<typeof setTimeout> | null = null;

async function openOrFocusMicPermissionTab(): Promise<void> {
  micPermissionOpening = true;
  if (micPermissionGuardTimer !== null) {
    clearTimeout(micPermissionGuardTimer);
    micPermissionGuardTimer = null;
  }
  await hideAllFloatingOverlays();

  const url = chrome.runtime.getURL(MIC_PERMISSION_PAGE_PATH);
  try {
    const existing = await chrome.tabs.query({ url });
    const tab = existing[0];
    if (tab?.id !== undefined) {
      await chrome.tabs.update(tab.id, { active: true });
      if (tab.windowId !== undefined) {
        await chrome.windows.update(tab.windowId, { focused: true }).catch(() => {});
      }
      return;
    }
    await chrome.tabs.create({ url });
  } catch {
    await chrome.tabs.create({ url }).catch(() => {});
  } finally {
    micPermissionGuardTimer = setTimeout(() => {
      micPermissionOpening = false;
      micPermissionGuardTimer = null;
    }, 450);
  }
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
  const reqSeq = ++voiceConnectSeq;
  try {
    const issued = await requestVoiceTokenApi(CALOVAN_ROOM_BASE_URL, roomId, participantToken);
    if (reqSeq !== voiceConnectSeq) return;
    // Abort if the user already left/ended or switched rooms while the token request was in flight
    const latest = await getSessionState();
    if (!latest.room || !isMatchingGeneration(sessionGeneration, latest.sessionGeneration)) {
      return;
    }

    const res = await sendToOffscreen({
      type: "OFFSCREEN_VOICE_CONNECT",
      sessionGeneration,
      authToken: issued.token,
      startMuted,
    });
    if (res?.voice) {
      await applyOffscreenVoiceState(sessionGeneration, res.voice, res.voiceSeq, true);
    }
    const expiresAtMs = Date.parse(issued.expiresOn);
    const delayMinutes = Number.isFinite(expiresAtMs)
      ? Math.max(1, Math.min(12, (expiresAtMs - Date.now() - 120_000) / 60_000))
      : 12;
    await chrome.alarms.create(VOICE_REFRESH_ALARM, { delayInMinutes: delayMinutes });
  } catch (err) {
    if (reqSeq !== voiceConnectSeq) return;
    const message = err instanceof Error ? err.message : "Room audio unavailable.";
    await updateSessionState(
      (prev) => {
        if (!prev.room || !isMatchingGeneration(sessionGeneration, prev.sessionGeneration)) {
          return null;
        }
        return {
          ...prev,
          voice: {
            ...prev.voice,
            status: "ERROR",
            micMuted: true,
            activeSpeakerId: null,
            unmutedParticipantIds: [],
            error: message,
          },
        };
      },
      { pushToTabs: true },
    );
  }
}

async function navigateActivePhoenixTab(symbol: string): Promise<void> {
  const targetUrl = phoenixSiteAdapter.buildMarketUrl(symbol);
  const tabs = await chrome.tabs.query({
    url: PHOENIX_URL_PATTERNS,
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
    }),
    { pushToTabs: true },
  );

  await sendToOffscreen({
    type: "OFFSCREEN_CONNECT_ROOM",
    sessionGeneration: snap.sessionGeneration,
    roomBaseUrl: CALOVAN_ROOM_BASE_URL,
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

  await pipTrackerStore.update((prev) => ({
    ...prev,
    dismissedForVisit: false,
    lastPhoenixSymbol: initialRoom.marketSymbol,
  }));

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
      };
    },
    { pushToTabs: true },
  );

  // Clear timers, alarms, close auto-followed overlays/PiP, and disconnect offscreen cleanly
  void chrome.alarms.clear(VOICE_REFRESH_ALARM).catch(() => {});
  void hideAllFloatingOverlays().catch(() => {});
  void closeAutoStandalonePipIfOpen().catch(() => {});
  void pipTrackerStore
    .update((prev) => ({
      ...prev,
      dismissedForVisit: false,
    }))
    .catch(() => {});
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
          roomBaseUrl: CALOVAN_ROOM_BASE_URL,
          roomId: session.room.roomId,
          participantId: session.room.participantId,
          participantToken: session.room.participantToken,
          marketSymbol: session.room.marketSymbol,
          walletAddress: prefs.walletAddress,
          sharePosition: prefs.sharePosition,
          hidePositionSize: prefs.hidePositionSize,
        });
        if (session.voice.status !== "IDLE") {
          void connectRoomVoice(
            session.room.roomId,
            session.room.participantToken,
            session.sessionGeneration,
            true,
          );
        }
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
      await applyOffscreenVoiceState(msg.sessionGeneration, msg.voice, msg.voiceSeq);
      return;

    case "OFFSCREEN_VOICE_NEEDS_MIC_PERMISSION": {
      const snap = await updateSessionState(
        (prev) => {
          if (!prev.room || !isMatchingGeneration(msg.sessionGeneration, prev.sessionGeneration)) {
            return null;
          }
          const cleared = clearParticipantSpeaking(prev.voice, prev.room.participantId);
          return {
            ...prev,
            voice: {
              ...cleared,
              micMuted: true,
              error: MIC_PERMISSION_REQUIRED_MESSAGE,
            },
          };
        },
        { pushToTabs: true },
      );
      if (snap.room && isMatchingGeneration(msg.sessionGeneration, snap.sessionGeneration)) {
        await openOrFocusMicPermissionTab();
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
  }
}

async function focusPhoenixTab(symbol?: string): Promise<void> {
  const tabs = await chrome.tabs.query({
    url: PHOENIX_URL_PATTERNS,
  });
  const target = tabs.find((t) => t.active) ?? tabs[0];
  if (target?.id !== undefined) {
    const updateProps: chrome.tabs.UpdateProperties = { active: true };
    if (symbol) {
      const clean = normalizeBaseSymbol(symbol);
      const currentCtx = target.url ? phoenixSiteAdapter.parseMarketFromUrl(target.url) : null;
      if (clean && currentCtx?.marketSymbol !== clean) {
        updateProps.url = phoenixSiteAdapter.buildMarketUrl(clean);
      }
    }
    await chrome.tabs.update(target.id, updateProps);
    if (target.windowId !== undefined) {
      await chrome.windows.update(target.windowId, { focused: true }).catch(() => {});
    }
    return;
  }
  await chrome.tabs.create({
    url: phoenixSiteAdapter.buildMarketUrl(symbol || "SOL"),
  });
}

async function applySetupToActivePhoenixTab(
  prefill: OrderPrefillRequest,
): Promise<OrderPrefillResult | undefined> {
  const symbol = normalizeBaseSymbol(prefill.marketId) || "SOL";
  const tabs = await chrome.tabs.query({
    url: PHOENIX_URL_PATTERNS,
  });
  let targetTab =
    tabs.find((t) => {
      const ctx = t.url ? phoenixSiteAdapter.parseMarketFromUrl(t.url) : null;
      return ctx?.marketSymbol === symbol;
    }) ??
    tabs.find((t) => t.active) ??
    tabs[0];

  if (!targetTab?.id) {
    targetTab = await chrome.tabs.create({
      url: phoenixSiteAdapter.buildMarketUrl(symbol),
      active: prefill.focusTab ?? true,
    });
    await new Promise((r) => setTimeout(r, 1_800));
  } else {
    const currentCtx = targetTab.url ? phoenixSiteAdapter.parseMarketFromUrl(targetTab.url) : null;
    const needsNav = !currentCtx || currentCtx.marketSymbol !== symbol;
    if (needsNav || prefill.focusTab) {
      await chrome.tabs.update(targetTab.id, {
        ...(needsNav ? { url: phoenixSiteAdapter.buildMarketUrl(symbol) } : {}),
        ...(prefill.focusTab ? { active: true } : {}),
      });
      if (prefill.focusTab && targetTab.windowId !== undefined) {
        await chrome.windows.update(targetTab.windowId, { focused: true }).catch(() => {});
      }
      if (needsNav) {
        await new Promise((r) => setTimeout(r, 1_500));
      }
    }
  }

  if (targetTab.id === undefined) return undefined;
  try {
    const res = (await chrome.tabs.sendMessage(targetTab.id, {
      type: "PREFILL_ORDER_FORM",
      prefill,
    } satisfies BackgroundToUiMessage)) as { prefill?: OrderPrefillResult } | undefined;
    return res?.prefill;
  } catch {
    return undefined;
  }
}

async function seedPhoenixTabTracker(): Promise<void> {
  try {
    const tabs = await chrome.tabs.query({
      url: PHOENIX_URL_PATTERNS,
    });
    await pipTrackerStore.update((prev) => {
      const nextPhoenixTabs: PipTrackerState["phoenixTabs"] = {};
      const nextActiveByWin = { ...prev.activeTabByWindow };
      let lastSym = prev.lastPhoenixSymbol;
      for (const tab of tabs) {
        if (tab.id === undefined || !tab.url) continue;
        const ctx = phoenixSiteAdapter.parseMarketFromUrl(tab.url);
        const sym = ctx?.marketSymbol || lastSym || "SOL";
        nextPhoenixTabs[String(tab.id)] = { symbol: sym, windowId: tab.windowId };
        if (tab.active) {
          lastSym = sym;
          nextActiveByWin[String(tab.windowId)] = {
            tabId: tab.id,
            isPhoenix: true,
            symbol: sym,
          };
        }
      }
      return {
        ...prev,
        phoenixTabs: nextPhoenixTabs,
        activeTabByWindow: nextActiveByWin,
        lastPhoenixSymbol: lastSym,
      };
    });
  } catch {
    // Non-fatal
  }
}

let overlaySyncChain: Promise<void> = Promise.resolve();

function enqueueOverlaySync<T>(task: () => Promise<T>): Promise<T> {
  const run = overlaySyncChain.then(task, task);
  overlaySyncChain = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

async function isDocumentPipStillOpen(tracker: PipTrackerState): Promise<boolean> {
  if (!tracker.documentPipOpen) return false;
  if (tracker.documentPipOwnerTabId !== null) {
    const ownerTab = await chrome.tabs.get(tracker.documentPipOwnerTabId).catch(() => null);
    if (!ownerTab) {
      await pipTrackerStore.update((prev) =>
        prev.documentPipOwnerTabId === tracker.documentPipOwnerTabId
          ? { ...prev, documentPipOpen: false, documentPipOwnerTabId: null }
          : prev,
      );
      return false;
    }
    return true;
  }
  // Owned by Side Panel (no tab id): verify Side Panel context is still open
  try {
    const contexts = await chrome.runtime.getContexts({
      contextTypes: [chrome.runtime.ContextType.SIDE_PANEL],
    });
    if (contexts.length === 0) {
      await pipTrackerStore.update((prev) =>
        prev.documentPipOwnerTabId === null ? { ...prev, documentPipOpen: false } : prev,
      );
      return false;
    }
  } catch {
    // Non-fatal
  }
  return true;
}

async function hideAllFloatingOverlaysLocked(exceptTabId?: number): Promise<void> {
  const tracker = await pipTrackerStore.read();
  const toHide = tracker.floatingOverlayTabIds.filter((id) => id !== exceptTabId);
  if (toHide.length === 0) return;

  await Promise.all(
    toHide.map((tabId) =>
      chrome.tabs
        .sendMessage(tabId, { type: "HIDE_FLOATING_OVERLAY" } satisfies BackgroundToUiMessage)
        .catch(() => {}),
    ),
  );

  await pipTrackerStore.update((prev) => ({
    ...prev,
    floatingOverlayTabIds:
      exceptTabId !== undefined
        ? prev.floatingOverlayTabIds.filter((id) => id === exceptTabId)
        : [],
  }));
}

async function hideAllFloatingOverlays(exceptTabId?: number): Promise<void> {
  await enqueueOverlaySync(() => hideAllFloatingOverlaysLocked(exceptTabId));
}

async function showFloatingOverlayOnTabLocked(
  tabId: number,
  options?: { bypassTabSwitchPref?: boolean },
): Promise<void> {
  const liveTab = await chrome.tabs.get(tabId).catch(() => null);
  if (!liveTab || liveTab.id === undefined || !liveTab.active) return;

  const extOrigin = chrome.runtime.getURL("");
  const tabUrl = liveTab.url || liveTab.pendingUrl || "";
  const isExtPage = isCalovanExtensionTab(liveTab);
  const isPhoenix = Boolean(tabUrl && phoenixSiteAdapter.matchesUrl(tabUrl));
  const injectable = isInjectableWebUrl(tabUrl, extOrigin, CALOVAN_ROOM_BASE_URL);

  const [prefs, session, tracker] = await Promise.all([
    getPreferences(),
    getSessionState(),
    pipTrackerStore.read(),
  ]);
  const [docPipOpen, standaloneAlive] = await Promise.all([
    isDocumentPipStillOpen(tracker),
    isStandalonePipAlive(tracker.standalonePipWindowId),
  ]);

  const allow = shouldAutoInjectFloatingOverlay({
    autoPipOnTabSwitch: options?.bypassTabSwitchPref ? true : prefs.autoPipOnTabSwitch,
    inRoom: Boolean(session.room),
    isInjectableTab: injectable,
    enteredPhoenixTab: isPhoenix,
    enteredExtensionPage: isExtPage,
    micPermissionActive: micPermissionOpening,
    documentPipOpen: docPipOpen,
    standalonePipOpen: standaloneAlive,
    dismissedForCurrentVisit: tracker.dismissedForVisit,
  });

  if (!allow || !session.room) {
    await hideAllFloatingOverlaysLocked();
    return;
  }

  const symbol =
    normalizeBaseSymbol(session.room.marketSymbol || tracker.lastPhoenixSymbol) || "SOL";
  const showMsg: BackgroundToUiMessage = {
    type: "SHOW_FLOATING_OVERLAY",
    symbol,
    roomId: session.room.roomId,
    defaultTab: "room",
  };

  // Register tab before mounting so immediate close/PiP clicks pass sender validation
  await pipTrackerStore.update((prev) => ({
    ...prev,
    floatingOverlayTabIds: prev.floatingOverlayTabIds.includes(tabId)
      ? prev.floatingOverlayTabIds
      : [...prev.floatingOverlayTabIds, tabId],
  }));

  try {
    let response: { ok?: boolean; documentPipOpen?: boolean } | undefined;
    try {
      response = (await chrome.tabs.sendMessage(tabId, showMsg)) as
        | { ok?: boolean; documentPipOpen?: boolean }
        | undefined;
    } catch {
      await chrome.scripting.executeScript({
        target: { tabId },
        files: [FLOATING_OVERLAY_SCRIPT_PATH],
      });
      response = (await chrome.tabs.sendMessage(tabId, showMsg)) as
        | { ok?: boolean; documentPipOpen?: boolean }
        | undefined;
    }

    if (response?.documentPipOpen) {
      await pipTrackerStore.update((prev) => ({
        ...prev,
        documentPipOpen: true,
        documentPipOwnerTabId: tabId,
        floatingOverlayTabIds: prev.floatingOverlayTabIds.filter((id) => id !== tabId),
      }));
      await hideAllFloatingOverlaysLocked();
      return;
    }

    await hideAllFloatingOverlaysLocked(tabId);
  } catch {
    // Restricted or closed tab: clean up tracking cleanly without popping a behind-Chrome window
    await pipTrackerStore.update((prev) => ({
      ...prev,
      floatingOverlayTabIds: prev.floatingOverlayTabIds.filter((id) => id !== tabId),
    }));
  }
}

async function syncFloatingOverlayForTab(
  tabId: number,
  options?: { bypassTabSwitchPref?: boolean },
): Promise<void> {
  await enqueueOverlaySync(() => showFloatingOverlayOnTabLocked(tabId, options));
}

async function isStandalonePipAlive(windowId: number | null): Promise<boolean> {
  if (windowId === null) return false;
  try {
    const win = await chrome.windows.get(windowId);
    return Boolean(win && win.id !== undefined);
  } catch {
    return false;
  }
}

async function openStandalonePipWindow(
  symbol: string | undefined,
  anchorWindowId: number | undefined,
  autoOpened: boolean,
): Promise<void> {
  if (pipOpenPromise) {
    await pipOpenPromise;
    return;
  }
  pipOpenPromise = (async () => {
    await hideAllFloatingOverlays();
    const tracker = await pipTrackerStore.read();
    if (await isStandalonePipAlive(tracker.standalonePipWindowId)) {
      if (tracker.standalonePipWindowId !== null) {
        await chrome.windows
          .update(tracker.standalonePipWindowId, { focused: true })
          .catch(() => {});
      }
      if (!autoOpened && tracker.standalonePipAutoOpened) {
        await pipTrackerStore.update((prev) => ({
          ...prev,
          standalonePipAutoOpened: false,
          dismissedForVisit: false,
        }));
      }
      return;
    }

    const session = await getSessionState();
    const resolvedSym =
      normalizeBaseSymbol(symbol || session.room?.marketSymbol || tracker.lastPhoenixSymbol) ||
      "SOL";

    let anchorWin: chrome.windows.Window | null = null;
    if (anchorWindowId !== undefined) {
      anchorWin = await chrome.windows.get(anchorWindowId).catch(() => null);
    }
    if (!anchorWin) {
      anchorWin = await chrome.windows.getLastFocused().catch(() => null);
    }
    const targetWidth = PIP_FULL_WIDTH;
    const targetHeight = PIP_FULL_HEIGHT + 28;
    const bounds = computePipWindowBounds(anchorWin, targetWidth, targetHeight);
    const defaultTabParam = session.room ? "&tab=room" : "&tab=perps";
    const pipUrl = chrome.runtime.getURL(
      `${PIP_PAGE_PATH}?symbol=${encodeURIComponent(resolvedSym)}${defaultTabParam}${autoOpened ? "&auto=1" : ""}`,
    );

    const created = await chrome.windows.create({
      url: pipUrl,
      type: "popup",
      left: bounds.left,
      top: bounds.top,
      width: bounds.width,
      height: bounds.height,
      focused: true,
    });

    await pipTrackerStore.update((prev) => ({
      ...prev,
      standalonePipWindowId: created?.id ?? null,
      standalonePipAutoOpened: autoOpened,
      dismissedForVisit: autoOpened ? prev.dismissedForVisit : false,
      lastPhoenixSymbol: resolvedSym,
    }));
  })().finally(() => {
    pipOpenPromise = null;
  });

  await pipOpenPromise;
}

async function closeStandalonePipWindow(onlyIfAutoOpened: boolean): Promise<void> {
  const tracker = await pipTrackerStore.read();
  if (tracker.standalonePipWindowId === null) return;
  if (onlyIfAutoOpened && (!tracker.standalonePipAutoOpened || tracker.documentPipOpen)) {
    return;
  }
  const winId = tracker.standalonePipWindowId;
  await pipTrackerStore.update((prev) =>
    prev.standalonePipWindowId === winId
      ? { ...prev, standalonePipWindowId: null, standalonePipAutoOpened: false }
      : prev,
  );
  await chrome.windows.remove(winId).catch(() => {});
}

async function closeAutoStandalonePipIfOpen(): Promise<void> {
  await closeStandalonePipWindow(true);
}

// --- Hybrid Option 1 + Option 2 Wallet Vault & Companion Signer Helpers ---

let suppressAutoDetectWallet = false;

async function refreshPipWalletStatus(queryRpc = true): Promise<PipWalletStatusSnapshot> {
  const [encrypted, unlocked, prefs, currentSession] = await Promise.all([
    readEncryptedVaultRecord(),
    readUnlockedVaultSeed(),
    getPreferences(),
    getSessionState(),
  ]);

  const publicKey = encrypted?.publicKey ?? null;
  let mainWallet = isValidSolanaAddress(prefs.walletAddress) ? prefs.walletAddress.trim() : "";

  // Auto-detect an already-connected wallet on any open Phoenix tab (replaces manual Detect button)
  if (queryRpc && !mainWallet && !suppressAutoDetectWallet) {
    const detected = await resolveMainWalletAddress({
      allowInteractiveConnect: false,
      venue: "calovan",
    }).catch(() => "");
    if (detected && isValidSolanaAddress(detected)) {
      mainWallet = detected.trim();
    }
  }

  let solBalance =
    publicKey && currentSession.pipWallet.publicKey === publicKey
      ? currentSession.pipWallet.solBalance
      : null;
  let usdcBalance =
    publicKey && currentSession.pipWallet.publicKey === publicKey
      ? currentSession.pipWallet.usdcBalance
      : null;
  let mainWalletSolBalance =
    mainWallet && currentSession.pipWallet.phoenixOwnerWallet === mainWallet
      ? currentSession.pipWallet.mainWalletSolBalance
      : null;
  let mainWalletUsdcBalance =
    mainWallet && currentSession.pipWallet.phoenixOwnerWallet === mainWallet
      ? currentSession.pipWallet.mainWalletUsdcBalance
      : null;
  const targetPhoenixOwner = mainWallet || publicKey || null;
  const prevPhoenixOwner =
    currentSession.pipWallet.phoenixOwnerWallet ||
    (currentSession.pipWallet.phoenixKeySelfTraderExists ? currentSession.pipWallet.publicKey : null);
  const samePhoenixOwner = Boolean(targetPhoenixOwner && targetPhoenixOwner === prevPhoenixOwner);
  let phoenixFreeCollateralUsd = samePhoenixOwner
    ? (currentSession.pipWallet.phoenixFreeCollateralUsd ?? null)
    : null;
  let phoenixEffectiveCollateralUsd = samePhoenixOwner
    ? (currentSession.pipWallet.phoenixEffectiveCollateralUsd ?? null)
    : null;
  let phoenixTraderExists =
    mainWallet && currentSession.pipWallet.phoenixOwnerWallet === mainWallet
      ? currentSession.pipWallet.phoenixTraderExists
      : null;
  let phoenixKeySelfTraderExists =
    publicKey && currentSession.pipWallet.publicKey === publicKey
      ? (currentSession.pipWallet.phoenixKeySelfTraderExists ?? null)
      : null;
  let phoenixPositionAuthority =
    mainWallet && currentSession.pipWallet.phoenixOwnerWallet === mainWallet
      ? currentSession.pipWallet.phoenixPositionAuthority
      : null;
  let phoenixDelegated =
    Boolean(publicKey) && Boolean(mainWallet) && phoenixPositionAuthority === publicKey;
  let checkError: string | null = null;

  if (queryRpc) {
    const errors: string[] = [];
    if (publicKey) {
      if (!mainWallet) {
        const [balOutcome, selfDelOutcome, selfColOutcome] = await Promise.allSettled([
          fetchSolAndUsdcBalances(publicKey),
          fetchPhoenixOnChainDelegation(publicKey, publicKey),
          fetchPhoenixTraderCollateral(publicKey),
        ]);
        if (balOutcome.status === "fulfilled") {
          solBalance = balOutcome.value.solBalance;
          usdcBalance = balOutcome.value.usdcBalance;
        } else {
          errors.push(
            balOutcome.reason instanceof Error
              ? balOutcome.reason.message
              : "Could not load PiP wallet balances.",
          );
        }
        if (selfDelOutcome.status === "fulfilled") {
          phoenixKeySelfTraderExists = selfDelOutcome.value.traderAccountExists;
        }
        if (selfColOutcome.status === "fulfilled") {
          if (selfColOutcome.value.freeCollateralUsd !== null) {
            phoenixFreeCollateralUsd = selfColOutcome.value.freeCollateralUsd;
          }
          if (selfColOutcome.value.effectiveCollateralUsd !== null) {
            phoenixEffectiveCollateralUsd = selfColOutcome.value.effectiveCollateralUsd;
          }
        }
      } else {
        try {
          const balances = await fetchSolAndUsdcBalances(publicKey);
          solBalance = balances.solBalance;
          usdcBalance = balances.usdcBalance;
        } catch (err) {
          errors.push(err instanceof Error ? err.message : "Could not load PiP wallet balances.");
        }
      }
    } else {
      solBalance = null;
      usdcBalance = null;
      phoenixKeySelfTraderExists = null;
    }

    if (mainWallet) {
      const [delOutcome, mainBalOutcome, colOutcome] = await Promise.allSettled([
        fetchPhoenixOnChainDelegation(mainWallet, publicKey),
        fetchSolAndUsdcBalances(mainWallet),
        fetchPhoenixTraderCollateral(mainWallet),
      ]);
      if (delOutcome.status === "fulfilled") {
        phoenixTraderExists = delOutcome.value.traderAccountExists;
        phoenixPositionAuthority = delOutcome.value.currentPositionAuthority;
        phoenixDelegated = delOutcome.value.isDelegatedToExpectedKey;
        if (publicKey && mainWallet === publicKey) {
          phoenixKeySelfTraderExists = phoenixTraderExists;
        }
      } else {
        errors.push(
          delOutcome.reason instanceof Error
            ? delOutcome.reason.message
            : "Could not inspect Phoenix on-chain delegation.",
        );
      }
      if (mainBalOutcome.status === "fulfilled") {
        mainWalletSolBalance = mainBalOutcome.value.solBalance;
        mainWalletUsdcBalance = mainBalOutcome.value.usdcBalance;
      }
      if (colOutcome.status === "fulfilled") {
        if (colOutcome.value.freeCollateralUsd !== null) {
          phoenixFreeCollateralUsd = colOutcome.value.freeCollateralUsd;
        }
        if (colOutcome.value.effectiveCollateralUsd !== null) {
          phoenixEffectiveCollateralUsd = colOutcome.value.effectiveCollateralUsd;
        }
      }
    } else {
      mainWalletSolBalance = null;
      mainWalletUsdcBalance = null;
      phoenixTraderExists = null;
      phoenixPositionAuthority = null;
      phoenixDelegated = false;
      if (!publicKey) {
        phoenixFreeCollateralUsd = null;
        phoenixEffectiveCollateralUsd = null;
      }
    }

    if (errors.length > 0) {
      checkError = errors[0];
    }
  }

  const nextStatus: PipWalletStatusSnapshot = {
    configured: Boolean(encrypted),
    unlocked: Boolean(encrypted && unlocked && unlocked.publicKey === encrypted.publicKey),
    unlockMethod: getVaultUnlockMethod(encrypted),
    publicKey,
    solBalance,
    usdcBalance,
    mainWalletSolBalance,
    mainWalletUsdcBalance,
    phoenixFreeCollateralUsd,
    phoenixEffectiveCollateralUsd,
    phoenixOwnerWallet: mainWallet || null,
    phoenixTraderExists,
    phoenixKeySelfTraderExists,
    phoenixPositionAuthority,
    phoenixDelegated,
    lastCheckedAtMs: queryRpc ? Date.now() : currentSession.pipWallet.lastCheckedAtMs,
    checkError,
  };

  await updateSessionState((prev) => ({ ...prev, pipWallet: nextStatus }), { pushToTabs: true });
  return nextStatus;
}

async function isHostedSignerLive(baseUrl: string): Promise<boolean> {
  const origin = baseUrl.replace(/\/+$/, "");
  if (
    hostedSignerProbeCache &&
    hostedSignerProbeCache.origin === origin &&
    Date.now() - hostedSignerProbeCache.checkedAtMs < 5 * 60_000
  ) {
    return hostedSignerProbeCache.ok;
  }
  try {
    const res = await fetch(`${origin}/sign`, { method: "GET", cache: "no-store" });
    const ct = res.headers.get("content-type") ?? "";
    const ok = res.ok && ct.includes("text/html");
    hostedSignerProbeCache = { origin, ok, checkedAtMs: Date.now() };
    return ok;
  } catch {
    hostedSignerProbeCache = { origin, ok: false, checkedAtMs: Date.now() };
    return false;
  }
}

function settleCompanionSign(requestId: string, outcome: CompanionSignOutcome): void {
  const entry = pendingCompanionSigns.get(requestId);
  if (!entry) return;
  pendingCompanionSigns.delete(requestId);
  clearTimeout(entry.timer);
  const winId = entry.windowId;
  if (winId !== null) {
    void chrome.windows.remove(winId).catch(() => {});
  }
  entry.resolve(outcome);
}

async function waitForTabComplete(tabId: number, timeoutMs = 15_000): Promise<void> {
  const initial = await chrome.tabs.get(tabId).catch(() => null);
  if (initial?.status === "complete") return;
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      chrome.tabs.onUpdated.removeListener(onUpdated);
      resolve();
    }, timeoutMs);
    const onUpdated = (updatedId: number, info: { status?: string }) => {
      if (updatedId !== tabId || info.status !== "complete") return;
      clearTimeout(timer);
      chrome.tabs.onUpdated.removeListener(onUpdated);
      resolve();
    };
    chrome.tabs.onUpdated.addListener(onUpdated);
  });
}

async function signViaEphemeralPhoenixPopup(params: {
  mode: "sign_tx" | "connect_only";
  transactionBase64?: string;
  sendDirectly?: boolean;
}): Promise<CompanionSignOutcome> {
  const created = await chrome.windows.create({
    url: "https://www.phoenix.trade/SOL",
    type: "popup",
    width: 440,
    height: 540,
    focused: true,
  });
  const winId = created?.id ?? null;
  const tabId = created?.tabs?.[0]?.id ?? null;
  if (winId !== null) ephemeralSignerWindowIds.add(winId);
  if (tabId !== null) ephemeralSignerTabIds.add(tabId);

  try {
    if (tabId === null) {
      return { error: "Could not open wallet signer window." };
    }
    await waitForTabComplete(tabId, 16_000);
    // Allow page-bridge.js + content.js + Wallet Standard extensions to finish registering
    await new Promise((r) => setTimeout(r, 1_100));

    if (params.mode === "connect_only") {
      const detected = (await chrome.tabs
        .sendMessage(tabId, { type: "READ_WALLET_FROM_TAB" } satisfies BackgroundToUiMessage)
        .catch(() => null)) as { address?: string | null } | null;
      if (detected?.address && isValidSolanaAddress(detected.address)) {
        return { walletAddress: detected.address };
      }
      return {
        error:
          "Connect your Solana wallet (Phantom, Solflare, or Backpack) on phoenix.trade first, or link it in Calovan settings.",
      };
    }

    if (!params.transactionBase64) {
      return { error: "Missing transaction payload." };
    }

    const res = (await chrome.tabs
      .sendMessage(tabId, {
        type: "SIGN_JUPITER_TX",
        transactionBase64: params.transactionBase64,
        sendDirectly: Boolean(params.sendDirectly),
      } satisfies BackgroundToUiMessage)
      .catch(() => ({
        error: "Could not reach browser wallet on signer popup.",
      }))) as CompanionSignOutcome;
    return res;
  } finally {
    if (winId !== null) {
      await chrome.windows.remove(winId).catch(() => {});
      ephemeralSignerWindowIds.delete(winId);
    }
    if (tabId !== null) {
      ephemeralSignerTabIds.delete(tabId);
    }
  }
}

/**
 * Option 1 Non-Custodial Wallet Signer Bridge:
 * 1. Reuses an already-open phoenix.trade tab (if present and wallet responds) — zero extra popups.
 * 2. Otherwise (e.g. user closed phoenix.trade and is trading from PiP!), opens our sleek
 *    https://live.calovan.xyz/sign?req=<id> companion signer popup (auto-closes after approval).
 * 3. If /sign isn't live yet on the configured room worker host, seamlessly falls back to an
 *    ephemeral compact phoenix.trade signer popup so Option 1 works out-of-the-box immediately.
 */
async function requestWalletViaOption1(params: {
  mode: "sign_tx" | "connect_only";
  venue: "phoenix" | "jupiter" | "calovan";
  title: string;
  summary: string;
  transactionBase64?: string;
  sendDirectly?: boolean;
  expectedWallet?: string;
  preferExistingTab?: boolean;
}): Promise<CompanionSignOutcome> {
  if (params.preferExistingTab !== false) {
    const phoenixTabs = await chrome.tabs.query({
      url: PHOENIX_URL_PATTERNS,
    });
    const usableTabs = phoenixTabs.filter(
      (t) => t.id !== undefined && !ephemeralSignerTabIds.has(t.id),
    );
    const signTab = usableTabs.find((t) => t.active) ?? usableTabs[0];

    if (signTab?.id !== undefined) {
      if (params.mode === "connect_only") {
        const detected = (await chrome.tabs
          .sendMessage(signTab.id, {
            type: "READ_WALLET_FROM_TAB",
          } satisfies BackgroundToUiMessage)
          .catch(() => null)) as { address?: string | null } | null;
        if (detected?.address && isValidSolanaAddress(detected.address)) {
          return { walletAddress: detected.address };
        }
      } else if (params.transactionBase64) {
        const tabSign = (await chrome.tabs
          .sendMessage(signTab.id, {
            type: "SIGN_JUPITER_TX",
            transactionBase64: params.transactionBase64,
            sendDirectly: Boolean(params.sendDirectly),
          } satisfies BackgroundToUiMessage)
          .catch(() => null)) as CompanionSignOutcome | null;

        if (tabSign && !tabSign.error && (tabSign.signature || tabSign.signedTransactionBase64)) {
          return tabSign;
        }
        // If user explicitly rejected on the open Phoenix tab, don't pop a second window
        if (tabSign?.error && !/no solana browser wallet|could not reach/i.test(tabSign.error)) {
          return tabSign;
        }
      }
    }
  }

  const baseUrl = CALOVAN_ROOM_BASE_URL;
  const hostedLive = await isHostedSignerLive(baseUrl);

  if (!hostedLive) {
    return signViaEphemeralPhoenixPopup({
      mode: params.mode,
      transactionBase64: params.transactionBase64,
      sendDirectly: params.sendDirectly,
    });
  }

  const requestId = `sign_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
  const req: PendingCompanionSignRequest = {
    requestId,
    mode: params.mode,
    venue: params.venue,
    title: params.title,
    summary: params.summary,
    transactionBase64: params.transactionBase64,
    sendDirectly: params.sendDirectly,
    expectedWallet: params.expectedWallet,
    createdAtMs: Date.now(),
  };

  return new Promise<CompanionSignOutcome>((resolve) => {
    const timer = setTimeout(() => {
      settleCompanionSign(requestId, { error: "Wallet signing timed out." });
    }, 90_000);

    const entry: ActiveCompanionSignEntry = {
      req,
      windowId: null,
      resolve,
      timer,
    };
    pendingCompanionSigns.set(requestId, entry);

    void chrome.windows
      .create({
        url: `${baseUrl}/sign?req=${encodeURIComponent(requestId)}`,
        type: "popup",
        width: 420,
        height: 520,
        focused: true,
      })
      .then((win) => {
        if (win?.id !== undefined) {
          entry.windowId = win.id;
          ephemeralSignerWindowIds.add(win.id);
        }
        if (win?.tabs?.[0]?.id !== undefined) {
          ephemeralSignerTabIds.add(win.tabs[0].id);
        }
      })
      .catch((err) => {
        settleCompanionSign(requestId, {
          error: err instanceof Error ? err.message : "Could not open Companion Wallet Signer.",
        });
      });
  });
}

async function resolveMainWalletAddress(options: {
  allowInteractiveConnect: boolean;
  venue: "phoenix" | "jupiter" | "calovan";
  title?: string;
  summary?: string;
}): Promise<string> {
  const prefs = await getPreferences();
  if (isValidSolanaAddress(prefs.walletAddress)) {
    return prefs.walletAddress.trim();
  }

  const phoenixTabs = await chrome.tabs.query({
    url: PHOENIX_URL_PATTERNS,
  });
  const usableTab = phoenixTabs.find((t) => t.id !== undefined && !ephemeralSignerTabIds.has(t.id));
  if (usableTab?.id !== undefined) {
    const detected = (await chrome.tabs
      .sendMessage(usableTab.id, { type: "READ_WALLET_FROM_TAB" } satisfies BackgroundToUiMessage)
      .catch(() => null)) as { address?: string | null } | null;
    if (detected?.address && isValidSolanaAddress(detected.address)) {
      const addr = detected.address.trim();
      await savePreferences({ walletAddress: addr });
      await updateSessionState((prev) => ({ ...prev }), { pushToTabs: true });
      return addr;
    }
  }

  if (!options.allowInteractiveConnect) return "";

  const connected = await requestWalletViaOption1({
    mode: "connect_only",
    venue: options.venue,
    title: options.title ?? "Connect Solana Wallet",
    summary:
      options.summary ??
      "Connect Phantom, Solflare, or Backpack so Calovan PiP can prepare your non-custodial transaction.",
    preferExistingTab: false,
  });

  if (connected.walletAddress && isValidSolanaAddress(connected.walletAddress)) {
    const addr = connected.walletAddress.trim();
    await savePreferences({ walletAddress: addr });
    await updateSessionState((prev) => ({ ...prev }), { pushToTabs: true });
    return addr;
  }

  return "";
}

async function broadcastTradeCalloutIfInRoom(params: {
  action: "opened" | "closed" | "limit";
  isLong: boolean;
  price: number;
  marketSymbol: string;
}): Promise<void> {
  const session = await getSessionState();
  if (!session.room) return;
  await sendToOffscreen({
    type: "OFFSCREEN_SEND_COMMAND",
    command: {
      type: "trade_callout",
      action: params.action,
      isLong: params.isLong,
      price: params.price,
      marketSymbol: params.marketSymbol,
    },
  });
}

const ALLOWED_ICON_MIMES = new Set(["image/png", "image/webp", "image/svg+xml", "image/jpeg"]);
let assetCatalogRefreshPromise: Promise<CachedAssetCatalog | null> | null = null;
const assetIconDataUrlCache = new Map<string, string>();

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  return bytesToBase64(new Uint8Array(buffer));
}

async function readCachedAssetCatalog(): Promise<CachedAssetCatalog | null> {
  try {
    const stored = await chrome.storage.local.get(ASSET_CATALOG_STORAGE_KEY);
    const catalog = stored?.[ASSET_CATALOG_STORAGE_KEY] as CachedAssetCatalog | undefined;
    if (
      catalog &&
      typeof catalog === "object" &&
      catalog.assets &&
      typeof catalog.fetchedAtMs === "number"
    ) {
      return catalog;
    }
  } catch {}
  return null;
}

async function refreshAssetCatalog(force = false): Promise<CachedAssetCatalog | null> {
  const existing = await readCachedAssetCatalog();
  const shouldForce = force || hasUntrustedAssetIcon(existing);
  if (
    !shouldForce &&
    existing &&
    Object.keys(existing.assets).length > 0 &&
    Date.now() - existing.fetchedAtMs < ASSET_CATALOG_TTL_MS
  ) {
    return existing;
  }

  if (assetCatalogRefreshPromise) {
    return assetCatalogRefreshPromise;
  }

  assetCatalogRefreshPromise = (async () => {
    try {
      const headers: Record<string, string> = { accept: "application/json" };
      if (!shouldForce && existing?.etag) {
        headers["if-none-match"] = existing.etag;
      }
      const res = await fetch(`${DEFAULT_EDGE_WORKER_URL}${ASSET_MANIFEST_PATH}`, {
        method: "GET",
        headers,
        signal: AbortSignal.timeout(10_000),
      });

      if (res.status === 304 && existing) {
        const refreshed: CachedAssetCatalog = {
          ...existing,
          fetchedAtMs: Date.now(),
        };
        await chrome.storage.local.set({ [ASSET_CATALOG_STORAGE_KEY]: refreshed }).catch(() => {});
        return refreshed;
      }

      if (!res.ok) {
        return existing;
      }

      const json = (await res.json()) as unknown;
      const parsed = parseAssetManifest(json, DEFAULT_EDGE_WORKER_URL);
      if (!parsed) {
        return existing;
      }

      const nextCatalog: CachedAssetCatalog = {
        revision: parsed.revision,
        etag: res.headers.get("etag"),
        fetchedAtMs: Date.now(),
        assets: parsed.assets,
      };
      await chrome.storage.local.set({ [ASSET_CATALOG_STORAGE_KEY]: nextCatalog }).catch(() => {});
      return nextCatalog;
    } catch {
      return existing;
    } finally {
      assetCatalogRefreshPromise = null;
    }
  })();

  return assetCatalogRefreshPromise;
}

async function fetchAssetIconAsDataUrl(url: string): Promise<string | null> {
  if (!isTrustedAssetIconUrl(url)) return null;
  const cached = assetIconDataUrlCache.get(url);
  if (cached) return cached;

  try {
    const res = await fetch(url, {
      method: "GET",
      headers: { accept: "image/png,image/webp,image/svg+xml,image/jpeg,*/*;q=0.8" },
      signal: AbortSignal.timeout(8_000),
    });
    if (!res.ok) return null;
    const rawMime =
      (res.headers.get("content-type") ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
    if (!ALLOWED_ICON_MIMES.has(rawMime)) return null;
    const buf = await res.arrayBuffer();
    if (buf.byteLength === 0 || buf.byteLength > MAX_ASSET_ICON_BYTES) return null;
    const dataUrl = `data:${rawMime};base64,${arrayBufferToBase64(buf)}`;
    if (assetIconDataUrlCache.size >= 128) {
      const oldestKey = assetIconDataUrlCache.keys().next().value;
      if (oldestKey) assetIconDataUrlCache.delete(oldestKey);
    }
    assetIconDataUrlCache.set(url, dataUrl);
    return dataUrl;
  } catch {
    return null;
  }
}

// --- Top-level synchronous MV3 event listener registration ---

chrome.runtime.onInstalled.addListener(async () => {
  await getInstallId();
  const state = await updateSessionState((prev) => ({ ...prev, busy: false, error: null }));
  await updateActionBadge(state.room);
  await seedPhoenixTabTracker();
  await refreshPipWalletStatus(false);
  void refreshAssetCatalog(true);
});

chrome.runtime.onStartup.addListener(async () => {
  await seedPhoenixTabTracker();
  await refreshPipWalletStatus(false);
  void refreshAssetCatalog(false);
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
  // Seed Phoenix tab tracker whenever a phoenix.trade overlay port connects (covers reloads)
  const senderTab = port.sender?.tab;
  if (
    senderTab?.id !== undefined &&
    senderTab.url &&
    phoenixSiteAdapter.matchesUrl(senderTab.url)
  ) {
    const ctx = phoenixSiteAdapter.parseMarketFromUrl(senderTab.url);
    const tabIdKey = String(senderTab.id);
    void pipTrackerStore.update((prev) => {
      const sym = ctx?.marketSymbol || prev.lastPhoenixSymbol || "SOL";
      return {
        ...prev,
        phoenixTabs: {
          ...prev.phoenixTabs,
          [tabIdKey]: { symbol: sym, windowId: senderTab.windowId },
        },
        ...(senderTab.active
          ? {
              activeTabByWindow: {
                ...prev.activeTabByWindow,
                [String(senderTab.windowId)]: {
                  tabId: senderTab.id!,
                  isPhoenix: true,
                  symbol: sym,
                },
              },
              lastPhoenixSymbol: sym,
            }
          : {}),
      };
    });
  }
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

chrome.windows.onRemoved.addListener(async (windowId) => {
  if (ephemeralSignerWindowIds.has(windowId)) {
    ephemeralSignerWindowIds.delete(windowId);
    for (const [reqId, entry] of pendingCompanionSigns.entries()) {
      if (entry.windowId === windowId) {
        entry.windowId = null;
        settleCompanionSign(reqId, { error: "Signer window closed before approval." });
      }
    }
    return;
  }

  const tracker = await pipTrackerStore.read();
  if (tracker.standalonePipWindowId === windowId) {
    await pipTrackerStore.update((prev) => ({
      ...prev,
      standalonePipWindowId: null,
      standalonePipAutoOpened: false,
      documentPipOpen: false,
      documentPipOwnerTabId: null,
      dismissedForVisit: prev.standalonePipAutoOpened ? true : prev.dismissedForVisit,
    }));
  } else {
    await pipTrackerStore.update((prev) => {
      if (!prev.activeTabByWindow[String(windowId)]) return prev;
      const nextActive = { ...prev.activeTabByWindow };
      delete nextActive[String(windowId)];
      return { ...prev, activeTabByWindow: nextActive };
    });
  }
});

chrome.windows.onFocusChanged.addListener(async (windowId) => {
  if (
    windowId === chrome.windows.WINDOW_ID_NONE ||
    ephemeralSignerWindowIds.has(windowId)
  ) {
    return;
  }
  const tracker = await pipTrackerStore.read();
  if (tracker.standalonePipWindowId === windowId) return;

  const focusedWin = await chrome.windows.get(windowId, { populate: true }).catch(() => null);
  if (!focusedWin || focusedWin.type !== "normal") return;
  const activeTab = focusedWin.tabs?.find((t) => t.active);
  if (!activeTab || activeTab.id === undefined) return;

  const url = activeTab.url || activeTab.pendingUrl || "";
  if (url && phoenixSiteAdapter.matchesUrl(url)) {
    await pipTrackerStore.update((prev) => ({ ...prev, dismissedForVisit: false }));
    await hideAllFloatingOverlays();
    return;
  }
  if (isCalovanExtensionTab(activeTab)) {
    await hideAllFloatingOverlays();
    return;
  }
  await syncFloatingOverlayForTab(activeTab.id);
});

chrome.tabs.onRemoved.addListener(async (tabId, removeInfo) => {
  if (ephemeralSignerTabIds.has(tabId)) {
    ephemeralSignerTabIds.delete(tabId);
    return;
  }
  const tracker = await pipTrackerStore.read();
  const key = String(tabId);
  const closedPhoenix = tracker.phoenixTabs[key];
  const wasOverlayTab = tracker.floatingOverlayTabIds.includes(tabId);
  const wasDocPipOwner = tracker.documentPipOwnerTabId === tabId;

  if (wasOverlayTab || wasDocPipOwner || closedPhoenix) {
    await pipTrackerStore.update((prev) => {
      const nextPhoenixTabs = { ...prev.phoenixTabs };
      if (closedPhoenix) delete nextPhoenixTabs[key];
      const closesDocPip = prev.documentPipOwnerTabId === tabId;
      return {
        ...prev,
        phoenixTabs: nextPhoenixTabs,
        floatingOverlayTabIds: prev.floatingOverlayTabIds.filter((id) => id !== tabId),
        ...(closesDocPip ? { documentPipOpen: false, documentPipOwnerTabId: null } : {}),
        ...(closedPhoenix ? { dismissedForVisit: false } : {}),
      };
    });
  }

  if (!closedPhoenix) return;

  const [prefs, session, remainingTabs, latestTracker] = await Promise.all([
    getPreferences(),
    getSessionState(),
    chrome.tabs.query({ url: ["https://www.phoenix.trade/*", "https://phoenix.trade/*"] }),
    pipTrackerStore.read(),
  ]);
  const [standaloneAlive, docPipOpen] = await Promise.all([
    isStandalonePipAlive(latestTracker.standalonePipWindowId),
    isDocumentPipStillOpen(latestTracker),
  ]);

  if (
    shouldAutoSnapOnPhoenixClose({
      autoPipOnClose: prefs.autoPipOnClose,
      inRoom: Boolean(session.room),
      isWindowClosing: removeInfo.isWindowClosing,
      remainingPhoenixTabs: remainingTabs.length,
      standalonePipOpen: standaloneAlive,
      documentPipOpen: docPipOpen,
    })
  ) {
    const [nextActive] = await chrome.tabs
      .query({ active: true, windowId: removeInfo.windowId })
      .catch(() => []);
    if (nextActive?.id !== undefined) {
      await syncFloatingOverlayForTab(nextActive.id, { bypassTabSwitchPref: true });
    }
  }
});

function isCalovanExtensionTab(tab: Pick<chrome.tabs.Tab, "url" | "pendingUrl">): boolean {
  const extOrigin = chrome.runtime.getURL("");
  return (
    isInternalExtensionUrl(tab.url, extOrigin) || isInternalExtensionUrl(tab.pendingUrl, extOrigin)
  );
}

chrome.tabs.onActivated.addListener(async (activeInfo) => {
  if (
    ephemeralSignerTabIds.has(activeInfo.tabId) ||
    ephemeralSignerWindowIds.has(activeInfo.windowId)
  ) {
    return;
  }
  let tab: chrome.tabs.Tab;
  try {
    tab = await chrome.tabs.get(activeInfo.tabId);
  } catch {
    return;
  }
  const url = tab.url || tab.pendingUrl || "";
  const isExtPage = isCalovanExtensionTab(tab);
  const isExtPip = url.startsWith(chrome.runtime.getURL(PIP_PAGE_PATH));
  const isPhoenix = Boolean(url && phoenixSiteAdapter.matchesUrl(url));
  const marketCtx = isPhoenix ? phoenixSiteAdapter.parseMarketFromUrl(url) : null;
  const winKey = String(activeInfo.windowId);

  await pipTrackerStore.update((prev) => {
    const sym = marketCtx?.marketSymbol || prev.lastPhoenixSymbol || "SOL";
    const nextPhoenixTabs = { ...prev.phoenixTabs };
    if (isPhoenix) {
      nextPhoenixTabs[String(activeInfo.tabId)] = {
        symbol: sym,
        windowId: activeInfo.windowId,
      };
    }
    return {
      ...prev,
      phoenixTabs: nextPhoenixTabs,
      activeTabByWindow: {
        ...prev.activeTabByWindow,
        [winKey]: {
          tabId: activeInfo.tabId,
          isPhoenix,
          ...(isExtPage ? { isExtensionPage: true } : {}),
          ...(isPhoenix ? { symbol: sym } : {}),
        },
      },
      ...(isPhoenix ? { lastPhoenixSymbol: sym, dismissedForVisit: false } : {}),
    };
  });

  if (isPhoenix) {
    // Returning to Phoenix: hide any cross-tab floating overlay cleanly
    await hideAllFloatingOverlays();
    await closeAutoStandalonePipIfOpen();
    return;
  }

  if (isExtPage || micPermissionOpening) {
    // Internal Calovan tabs (mic-permission, passkey-auth, pip, etc.) must never receive auto-inject
    await hideAllFloatingOverlays();
    if (!isExtPip) {
      await closeAutoStandalonePipIfOpen();
    }
    return;
  }

  await syncFloatingOverlayForTab(activeInfo.tabId);
});

chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
  if (!changeInfo.url && changeInfo.status !== "complete") return;
  if (ephemeralSignerTabIds.has(tabId) || ephemeralSignerWindowIds.has(tab.windowId)) {
    return;
  }

  if (!changeInfo.url && changeInfo.status === "complete") {
    if (tab.active) {
      await syncFloatingOverlayForTab(tabId);
    }
    return;
  }

  const nextUrl = changeInfo.url!;
  const key = String(tabId);
  const isNowExtPage = isInternalExtensionUrl(nextUrl, chrome.runtime.getURL(""));
  const isNowPhoenix = phoenixSiteAdapter.matchesUrl(nextUrl);
  const marketCtx = isNowPhoenix ? phoenixSiteAdapter.parseMarketFromUrl(nextUrl) : null;

  const prevTracker = await pipTrackerStore.read();
  const wasPhoenix = prevTracker.phoenixTabs[key];

  if (!isNowPhoenix && wasPhoenix) {
    // User navigated their phoenix.trade tab away to another website
    await pipTrackerStore.update((prev) => {
      const nextPhoenixTabs = { ...prev.phoenixTabs };
      delete nextPhoenixTabs[key];
      const nextActive = { ...prev.activeTabByWindow };
      if (tab.active) {
        nextActive[String(tab.windowId)] = {
          tabId,
          isPhoenix: false,
          ...(isNowExtPage ? { isExtensionPage: true } : {}),
        };
      }
      const closesDocPip = prev.documentPipOwnerTabId === tabId;
      return {
        ...prev,
        phoenixTabs: nextPhoenixTabs,
        activeTabByWindow: nextActive,
        ...(closesDocPip ? { documentPipOpen: false, documentPipOwnerTabId: null } : {}),
      };
    });

    if (isNowExtPage || micPermissionOpening) {
      await hideAllFloatingOverlays();
      return;
    }

    if (tab.active && tab.status === "complete") {
      const [prefs, session, remainingTabs, latestTracker] = await Promise.all([
        getPreferences(),
        getSessionState(),
        chrome.tabs.query({ url: ["https://www.phoenix.trade/*", "https://phoenix.trade/*"] }),
        pipTrackerStore.read(),
      ]);
      const [standaloneAlive, docPipOpen] = await Promise.all([
        isStandalonePipAlive(latestTracker.standalonePipWindowId),
        isDocumentPipStillOpen(latestTracker),
      ]);
      const snapOnClose = shouldAutoSnapOnPhoenixClose({
        autoPipOnClose: prefs.autoPipOnClose,
        inRoom: Boolean(session.room),
        isWindowClosing: false,
        remainingPhoenixTabs: remainingTabs.length,
        standalonePipOpen: standaloneAlive,
        documentPipOpen: docPipOpen,
      });
      await syncFloatingOverlayForTab(tabId, { bypassTabSwitchPref: snapOnClose });
    }
    return;
  }

  if (isNowPhoenix) {
    const sym = marketCtx?.marketSymbol || prevTracker.lastPhoenixSymbol || "SOL";
    await pipTrackerStore.update((prev) => ({
      ...prev,
      phoenixTabs: {
        ...prev.phoenixTabs,
        [key]: { symbol: sym, windowId: tab.windowId },
      },
      ...(tab.active
        ? {
            activeTabByWindow: {
              ...prev.activeTabByWindow,
              [String(tab.windowId)]: { tabId, isPhoenix: true, symbol: sym },
            },
            lastPhoenixSymbol: sym,
            dismissedForVisit: false,
          }
        : {}),
    }));
    if (tab.active) {
      await hideAllFloatingOverlays();
    }
  } else if (isNowExtPage) {
    await hideAllFloatingOverlays();
  } else if (tab.active && tab.status === "complete") {
    await syncFloatingOverlayForTab(tabId);
  }

  // Only react to explicit URL navigations on an active tab so background tabs in other windows never hijack the room
  if (!tab.active || !marketCtx) return;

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
    const runtimeId = chrome.runtime.id;

    if (rawMsg.type.startsWith("OFFSCREEN_")) {
      if (!isOffscreenSender(sender, runtimeId)) {
        sendResponse({ ok: false, error: "Unauthorized offscreen message sender." });
        return;
      }
      (async () => {
        await handleOffscreenEvent(rawMsg as OffscreenToBackgroundMessage);
        sendResponse({ ok: true });
      })();
      return true;
    }

    const msg = rawMsg as UiToBackgroundMessage;

    if (msg.type === "SIGNER_GET_PENDING" || msg.type === "SIGNER_COMPLETE") {
      if (!isHostedSignerSender(sender, runtimeId, CALOVAN_ROOM_BASE_URL)) {
        sendResponse({ ok: false, error: "Unauthorized signer origin." });
        return;
      }
    } else if (msg.type === "PASSKEY_AUTH_GET_PENDING") {
      if (!isPasskeyAuthSender(sender, runtimeId)) {
        sendResponse({ ok: false, error: "Unauthorized passkey request sender." });
        return;
      }
    } else if (
      msg.type === "PIP_WALLET_CREATE_OR_IMPORT_PASSKEY" ||
      msg.type === "PIP_WALLET_PASSKEY_PREPARE" ||
      msg.type === "PIP_WALLET_UNLOCK_PASSKEY" ||
      msg.type === "PIP_WALLET_EXPORT_PASSKEY"
    ) {
      if (!isExtensionPageSender(sender, runtimeId)) {
        sendResponse({ ok: false, error: "Passkey vault operations require an extension page." });
        return;
      }
    } else if (
      msg.type === "SET_DOCUMENT_PIP_OPEN" ||
      msg.type === "DISMISS_FLOATING_OVERLAY"
    ) {
      // Validated asynchronously below so dynamically injected floating-overlay tabs can report lifecycle events
    } else if (!isTrustedCalovanUiSender(sender, runtimeId)) {
      sendResponse({ ok: false, error: "Unauthorized message sender." });
      return;
    }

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
        if (
          msg.type === "SET_DOCUMENT_PIP_OPEN" ||
          msg.type === "DISMISS_FLOATING_OVERLAY"
        ) {
          if (!isTrustedCalovanUiSender(sender, runtimeId)) {
            const tracker = await pipTrackerStore.read();
            const allowedTabs = new Set<number>(tracker.floatingOverlayTabIds);
            if (tracker.documentPipOwnerTabId !== null) {
              allowedTabs.add(tracker.documentPipOwnerTabId);
            }
            if (!isTrackedFloatingOverlaySender(sender, runtimeId, allowedTabs)) {
              sendResponse({ ok: false, error: "Unauthorized message sender." });
              return;
            }
          }
        }
        switch (msg.type) {
          case "GET_STATE": {
            let state = await getFullSnapshot();
            if (!state.pipWallet.configured && state.pipWallet.lastCheckedAtMs === null) {
              const vaultRec = await readEncryptedVaultRecord();
              if (vaultRec) {
                await refreshPipWalletStatus(false);
                state = await getFullSnapshot();
              }
            }
            if (
              state.pipWallet.lastCheckedAtMs === null &&
              (state.pipWallet.configured || state.preferences.walletAddress.trim().length > 0)
            ) {
              // Hydrate live balances & Phoenix delegation in background so UI can gate unfunded sliders upfront
              void refreshPipWalletStatus(true);
            }
            sendResponse({ ok: true, state });
            return;
          }

          case "START_ROOM": {
            const prefs = await getPreferences();
            const { clearedRoom } = await teardownRoom(null);
            if (clearedRoom) {
              void leaveRoomApi(
                CALOVAN_ROOM_BASE_URL,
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
              baseUrl: CALOVAN_ROOM_BASE_URL,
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
              void leaveRoomApi(
                CALOVAN_ROOM_BASE_URL,
                joined.roomId,
                joined.participantToken,
              ).catch(() => {});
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
              sendResponse({ ok: false, error: "Invalid room code or invite link.", state });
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
                  CALOVAN_ROOM_BASE_URL,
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
              baseUrl: CALOVAN_ROOM_BASE_URL,
              roomId: invite.roomId,
              participantId,
              avatarSeed: javaHashCode(participantId),
              displayName: prefs.displayName,
              venue: msg.venueId || "phoenix",
            });
            const latest = await getSessionState();
            if (!isMatchingGeneration(joinGen, latest.sessionGeneration)) {
              void leaveRoomApi(
                CALOVAN_ROOM_BASE_URL,
                joined.roomId,
                joined.participantToken,
              ).catch(() => {});
              sendResponse({ ok: true, state: await getFullSnapshot() });
              return;
            }
            const state = await handleStartOrJoinSuccess(joined, prefs, true);
            sendResponse({ ok: true, state });
            return;
          }

          case "LEAVE_ROOM": {
            const { snapshot, clearedRoom } = await teardownRoom(null);
            if (clearedRoom) {
              const closeSoloRoom = shouldCloseRoomOnLeave(clearedRoom) && clearedRoom.isHost;
              if (closeSoloRoom) {
                void endRoomApi(
                  CALOVAN_ROOM_BASE_URL,
                  clearedRoom.roomId,
                  clearedRoom.participantToken,
                ).catch(() =>
                  leaveRoomApi(
                    CALOVAN_ROOM_BASE_URL,
                    clearedRoom.roomId,
                    clearedRoom.participantToken,
                  ).catch(() => {}),
                );
              } else {
                void leaveRoomApi(
                  CALOVAN_ROOM_BASE_URL,
                  clearedRoom.roomId,
                  clearedRoom.participantToken,
                ).catch(() => {});
              }
            }
            sendResponse({ ok: true, state: snapshot });
            return;
          }

          case "END_ROOM": {
            const { snapshot, clearedRoom } = await teardownRoom(null);
            if (clearedRoom) {
              if (clearedRoom.isHost) {
                void endRoomApi(
                  CALOVAN_ROOM_BASE_URL,
                  clearedRoom.roomId,
                  clearedRoom.participantToken,
                ).catch(() =>
                  leaveRoomApi(
                    CALOVAN_ROOM_BASE_URL,
                    clearedRoom.roomId,
                    clearedRoom.participantToken,
                  ).catch(() => {}),
                );
              } else {
                void leaveRoomApi(
                  CALOVAN_ROOM_BASE_URL,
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
            const safePatch = sanitizePreferencePatch(msg.patch);
            const nextPrefs = await savePreferences(safePatch);
            const session = await getSessionState();
            if (session.room) {
              if (safePatch.displayName !== undefined) {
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
            if (safePatch.autoPipOnTabSwitch === false) {
              await hideAllFloatingOverlays();
            }
            if (safePatch.walletAddress !== undefined) {
              void refreshPipWalletStatus(true);
            }
            sendResponse({ ok: true, state });
            return;
          }

          case "LINK_WALLET": {
            const trimmed = msg.walletAddress.trim();
            suppressAutoDetectWallet = !trimmed;
            const nextPrefs = await savePreferences({ walletAddress: trimmed });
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
            void refreshPipWalletStatus(true);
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
              const res = await sendToOffscreen({
                type: "OFFSCREEN_VOICE_SET_MUTED",
                muted: !session.voice.micMuted,
              });
              if (res?.voice) {
                await applyOffscreenVoiceState(
                  session.sessionGeneration,
                  res.voice,
                  res.voiceSeq,
                  true,
                );
              }
            } else if (session.voice.status !== "CONNECTING") {
              await connectRoomVoice(
                session.room.roomId,
                session.room.participantToken,
                session.sessionGeneration,
                false,
              );
            }
            sendResponse({ ok: true, state: await getFullSnapshot() });
            return;
          }

          case "MIC_PERMISSION_GRANTED": {
            const session = await getSessionState();
            if (session.room) {
              if (session.voice.status === "CONNECTED") {
                const res = await sendToOffscreen({
                  type: "OFFSCREEN_VOICE_SET_MUTED",
                  muted: false,
                });
                if (res?.voice) {
                  await applyOffscreenVoiceState(
                    session.sessionGeneration,
                    res.voice,
                    res.voiceSeq,
                    true,
                  );
                }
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
              (prev) => {
                if (prev.room && prev.voice.micMuted && prev.voice.error) {
                  return null;
                }
                if (!prev.voice.error) return null;
                return {
                  ...prev,
                  voice: { ...prev.voice, error: null },
                };
              },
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

          case "FOCUS_PHOENIX_TAB": {
            await focusPhoenixTab(msg.symbol);
            sendResponse({ ok: true });
            return;
          }

          case "OPEN_STANDALONE_PIP": {
            await openStandalonePipWindow(msg.symbol, sender.tab?.windowId, false);
            sendResponse({ ok: true });
            return;
          }

          case "SET_DOCUMENT_PIP_OPEN": {
            const senderTabId = sender.tab?.id ?? null;
            const prevTracker = await pipTrackerStore.read();
            await pipTrackerStore.update((prev) => ({
              ...prev,
              documentPipOpen: msg.open,
              documentPipOwnerTabId: msg.open ? senderTabId : null,
              ...(msg.open ? {} : msg.dismissed ? { dismissedForVisit: true } : {}),
            }));
            // Strict mutual exclusion: never show auto-injected overlay (or another popup) alongside OS-level Document PiP
            if (msg.open) {
              await hideAllFloatingOverlays();
              const isSelfStandaloneHost =
                prevTracker.standalonePipWindowId !== null &&
                sender.tab?.windowId === prevTracker.standalonePipWindowId;
              if (!isSelfStandaloneHost) {
                await closeStandalonePipWindow(false);
              }
            }
            sendResponse({ ok: true });
            return;
          }

          case "DISMISS_FLOATING_OVERLAY": {
            await pipTrackerStore.update((prev) => ({
              ...prev,
              dismissedForVisit: true,
            }));
            await hideAllFloatingOverlays();
            sendResponse({ ok: true });
            return;
          }

          case "APPLY_SETUP_TO_TAB": {
            const prefill = await applySetupToActivePhoenixTab(msg.prefill);
            sendResponse({ ok: true, prefill });
            return;
          }

          case "PHOENIX_FETCH_COLLATERAL": {
            const [prefs, session] = await Promise.all([getPreferences(), getSessionState()]);
            const effectiveOwner = resolveEffectivePhoenixOwner(
              session.pipWallet,
              prefs.walletAddress,
            );
            const phoenixCollateral = effectiveOwner
              ? await fetchPhoenixTraderCollateral(effectiveOwner)
              : undefined;
            if (
              effectiveOwner &&
              phoenixCollateral &&
              (phoenixCollateral.freeCollateralUsd !== null ||
                phoenixCollateral.effectiveCollateralUsd !== null)
            ) {
              await updateSessionState(
                (prev) => {
                  const prevOwner = resolveEffectivePhoenixOwner(prev.pipWallet, prefs.walletAddress);
                  if (prevOwner !== effectiveOwner) return null;
                  const nextFree =
                    phoenixCollateral.freeCollateralUsd ??
                    prev.pipWallet.phoenixFreeCollateralUsd ??
                    null;
                  const nextEff =
                    phoenixCollateral.effectiveCollateralUsd ??
                    prev.pipWallet.phoenixEffectiveCollateralUsd ??
                    null;
                  if (
                    prev.pipWallet.phoenixFreeCollateralUsd === nextFree &&
                    prev.pipWallet.phoenixEffectiveCollateralUsd === nextEff
                  ) {
                    return null;
                  }
                  return {
                    ...prev,
                    pipWallet: {
                      ...prev.pipWallet,
                      phoenixFreeCollateralUsd: nextFree,
                      phoenixEffectiveCollateralUsd: nextEff,
                    },
                  };
                },
                { pushToTabs: true },
              );
            }
            sendResponse({ ok: true, phoenixCollateral });
            return;
          }

          case "FETCH_WALLET_BALANCES": {
            const prefs = await getPreferences();
            const target = (msg.walletAddress ?? prefs.walletAddress).trim();
            if (!target || !isValidSolanaAddress(target)) {
              sendResponse({ ok: true });
              return;
            }
            const balances = await fetchSolAndUsdcBalances(target);
            sendResponse({
              ok: true,
              walletBalances: {
                walletAddress: target,
                solBalance: balances.solBalance,
                usdcBalance: balances.usdcBalance,
              },
            });
            return;
          }

          case "SIGNER_GET_PENDING": {
            const entry = pendingCompanionSigns.get(msg.requestId);
            sendResponse({ ok: true, pendingSignRequest: entry?.req ?? null });
            return;
          }

          case "SIGNER_COMPLETE": {
            settleCompanionSign(msg.requestId, {
              walletAddress: msg.walletAddress,
              signedTransactionBase64: msg.signedTransactionBase64,
              signature: msg.signature,
              error: msg.error,
            });
            sendResponse({ ok: true });
            return;
          }

          case "CONNECT_WALLET_VIA_SIGNER": {
            suppressAutoDetectWallet = false;
            const addr = await resolveMainWalletAddress({
              allowInteractiveConnect: true,
              venue: "calovan",
              title: "Connect Main Solana Wallet",
              summary:
                "Connect Phantom, Solflare, or Backpack to link your wallet for Calovan PiP Option 1 signing and Phoenix delegation.",
            });
            if (!addr) {
              sendResponse({ ok: false, error: "Wallet connection cancelled or unavailable." });
              return;
            }
            await refreshPipWalletStatus(true);
            const state = await getFullSnapshot();
            sendResponse({ ok: true, walletAddress: addr, state });
            return;
          }

          case "PIP_WALLET_CREATE_OR_IMPORT_PASSKEY": {
            await createOrImportPipWalletWithPasskey({
              passkey: msg.passkey,
              secretKeyRaw: msg.secretKeyRaw,
            });
            pendingPasskeyAuthRequests.clear();
            const pipWallet = await refreshPipWalletStatus(true);
            const state = await getFullSnapshot();
            sendResponse({ ok: true, pipWallet, state });
            return;
          }

          case "PIP_WALLET_PASSKEY_PREPARE": {
            prunePasskeyAuthRequests();
            const encrypted = await readEncryptedVaultRecord();
            if (!encrypted) {
              sendResponse({ ok: false, error: "No 1-Click Session Key configured yet." });
              return;
            }
            if (encrypted.version !== 2) {
              sendResponse({
                ok: false,
                error:
                  "This legacy session key uses a passphrase. Unlock it with your passphrase or wipe it to use a Passkey.",
              });
              return;
            }
            const challenge = crypto.getRandomValues(new Uint8Array(32));
            const challengeB64 = bytesToBase64(challenge);
            await storePasskeyChallenge(challengeB64);
            sendResponse({
              ok: true,
              passkeyChallenge: {
                challengeB64,
                credentialIdB64: encrypted.credentialIdB64,
                rpId: encrypted.rpId,
                prfSaltB64: encrypted.unlockMethod === "passkey_prf" ? encrypted.prfSaltB64 : null,
                unlockMethod: encrypted.unlockMethod,
              },
            });
            return;
          }

          case "PIP_WALLET_UNLOCK": {
            await unlockPipWallet(msg.passphrase);
            const pipWallet = await refreshPipWalletStatus(true);
            const state = await getFullSnapshot();
            sendResponse({ ok: true, pipWallet, state });
            return;
          }

          case "PIP_WALLET_UNLOCK_PASSKEY": {
            const expectedChallenge = await consumePasskeyChallenge(msg.proof.challengeB64);
            const expectedOrigin = chrome.runtime.getURL("").replace(/\/$/, "");
            await unlockPipWalletWithPasskey(msg.proof, expectedChallenge, expectedOrigin);
            pendingPasskeyAuthRequests.clear();
            const pipWallet = await refreshPipWalletStatus(true);
            const state = await getFullSnapshot();
            sendResponse({ ok: true, pipWallet, state });
            return;
          }

          case "PIP_WALLET_LOCK": {
            await lockPipWallet();
            const pipWallet = await refreshPipWalletStatus(false);
            const state = await getFullSnapshot();
            sendResponse({ ok: true, pipWallet, state });
            return;
          }

          case "PIP_WALLET_WIPE": {
            await wipePipWallet();
            await clearPasskeyChallenges();
            pendingPasskeyAuthRequests.clear();
            const pipWallet = await refreshPipWalletStatus(false);
            const state = await getFullSnapshot();
            sendResponse({ ok: true, pipWallet, state });
            return;
          }

          case "PIP_WALLET_EXPORT": {
            const exportedSecret = await exportPipWalletSecret(msg.passphrase);
            sendResponse({ ok: true, exportedSecret });
            return;
          }

          case "PIP_WALLET_EXPORT_PASSKEY": {
            const expectedChallenge = await consumePasskeyChallenge(msg.proof.challengeB64);
            const expectedOrigin = chrome.runtime.getURL("").replace(/\/$/, "");
            const exportedSecret = await exportPipWalletSecretWithPasskey(
              msg.proof,
              expectedChallenge,
              expectedOrigin,
            );
            pendingPasskeyAuthRequests.clear();
            sendResponse({ ok: true, exportedSecret });
            return;
          }

          case "OPEN_PASSKEY_AUTH": {
            prunePasskeyAuthRequests();
            if (msg.action === "import") {
              // Validate secret key immediately before opening the Passkey window
              parseSolanaSecretKey(msg.secretKeyRaw ?? "");
            }
            const requestId = `pk_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
            const entry: PendingPasskeyAuthRequest = {
              requestId,
              action: msg.action,
              ...(msg.action === "import" && msg.secretKeyRaw
                ? { secretKeyRaw: msg.secretKeyRaw }
                : {}),
              ...(msg.walletLabel ? { walletLabel: msg.walletLabel } : {}),
              createdAtMs: Date.now(),
            };
            pendingPasskeyAuthRequests.set(requestId, entry);

            const authUrl = chrome.runtime.getURL(
              `${PASSKEY_AUTH_PAGE_PATH}?req=${encodeURIComponent(requestId)}`,
            );
            const lastWin = await chrome.windows.getLastFocused().catch(() => null);
            const width = 420;
            const height = msg.action === "export" ? 450 : 400;
            const left =
              lastWin && typeof lastWin.left === "number" && typeof lastWin.width === "number"
                ? Math.max(0, Math.round(lastWin.left + (lastWin.width - width) / 2))
                : undefined;
            const top =
              lastWin && typeof lastWin.top === "number" && typeof lastWin.height === "number"
                ? Math.max(0, Math.round(lastWin.top + (lastWin.height - height) / 2))
                : undefined;

            await chrome.windows.create({
              url: authUrl,
              type: "popup",
              width,
              height,
              ...(left !== undefined ? { left } : {}),
              ...(top !== undefined ? { top } : {}),
              focused: true,
            });
            sendResponse({ ok: true });
            return;
          }

          case "PASSKEY_AUTH_GET_PENDING": {
            prunePasskeyAuthRequests();
            const req = pendingPasskeyAuthRequests.get(msg.requestId) ?? null;
            if (req) {
              // Consume single-use auth request immediately so secretKeyRaw is wiped from SW memory
              pendingPasskeyAuthRequests.delete(msg.requestId);
            }
            sendResponse({ ok: true, pendingPasskeyAuth: req });
            return;
          }

          case "PIP_WALLET_REFRESH_STATUS": {
            const pipWallet = await refreshPipWalletStatus(true);
            const state = await getFullSnapshot();
            sendResponse({ ok: true, pipWallet, state });
            return;
          }

          case "PHOENIX_AUTHORIZE_DELEGATE": {
            const vault = await readEncryptedVaultRecord();
            if (!vault && !msg.revoke) {
              sendResponse({
                ok: false,
                error:
                  "Create or import a PiP Session Wallet first before authorizing Phoenix delegation.",
              });
              return;
            }

            const ownerWallet = await resolveMainWalletAddress({
              allowInteractiveConnect: true,
              venue: "phoenix",
              title: msg.revoke
                ? "Connect Wallet to Revoke Phoenix Session Key"
                : "Connect Wallet to Authorize Phoenix Session Key",
              summary:
                "Connect your main Phoenix wallet to sign the on-chain DelegateTrader permission.",
            });
            if (!ownerWallet) {
              sendResponse({
                ok: false,
                error: "Connect your main Phoenix wallet first to update delegation.",
              });
              return;
            }

            // Refresh on-chain account & SOL gas status before popping wallet signer
            const curPip = (await getSessionState()).pipWallet;
            const needsCheck =
              curPip.phoenixOwnerWallet !== ownerWallet ||
              curPip.mainWalletSolBalance === null ||
              curPip.phoenixTraderExists === null ||
              curPip.lastCheckedAtMs === null ||
              Date.now() - curPip.lastCheckedAtMs > 15_000;
            const freshPip = needsCheck ? await refreshPipWalletStatus(true) : curPip;
            const readiness = checkPhoenixAuthorizationReadiness(freshPip, ownerWallet, {
              revoke: Boolean(msg.revoke),
            });
            if (!readiness.ready) {
              sendResponse({
                ok: false,
                error: readiness.blocker ?? "Wallet is not ready to sign Phoenix delegation.",
              });
              return;
            }

            const newPositionAuthority = msg.revoke ? ownerWallet : vault!.publicKey;
            const built = await buildPhoenixDelegateTransaction({
              ownerWallet,
              newPositionAuthority,
            });

            const signOutcome = await requestWalletViaOption1({
              mode: "sign_tx",
              venue: "phoenix",
              title: built.title,
              summary: built.summary,
              transactionBase64: built.transactionBase64,
              sendDirectly: true,
              expectedWallet: ownerWallet,
              preferExistingTab: true,
            });

            if (signOutcome.error) {
              sendResponse({ ok: false, error: signOutcome.error });
              return;
            }

            let signature = signOutcome.signature ?? "";
            if (!signature && signOutcome.signedTransactionBase64) {
              signature = await sendSignedWireTransaction(signOutcome.signedTransactionBase64);
            }
            if (!signature) {
              sendResponse({ ok: false, error: "Wallet did not return a transaction signature." });
              return;
            }

            // Wait briefly for confirmation, then refresh on-chain Trader PDA delegation status
            await new Promise((r) => setTimeout(r, 1_800));
            await refreshPipWalletStatus(true);
            const state = await getFullSnapshot();
            sendResponse({
              ok: true,
              state,
              delegationResult: {
                signature,
                delegated: !msg.revoke,
                delegatePubkey: newPositionAuthority,
                message: msg.revoke
                  ? "Phoenix delegated session key revoked on-chain."
                  : "Phoenix 1-click delegated session key authorized on-chain!",
              },
            });
            return;
          }

          case "PHOENIX_EXECUTE_PIP_ORDER": {
            // Standalone imported Phoenix trader key fast path (no Main Wallet required)
            const [initPrefs, initSession] = await Promise.all([
              getPreferences(),
              getSessionState(),
            ]);
            if (
              !initPrefs.walletAddress.trim() &&
              initSession.pipWallet.configured &&
              initSession.pipWallet.unlocked
            ) {
              const standaloneStale =
                initSession.pipWallet.lastCheckedAtMs === null ||
                Date.now() - initSession.pipWallet.lastCheckedAtMs > 20_000 ||
                initSession.pipWallet.phoenixKeySelfTraderExists === null ||
                initSession.pipWallet.phoenixKeySelfTraderExists === undefined;
              const standaloneStatus = standaloneStale
                ? await refreshPipWalletStatus(true)
                : initSession.pipWallet;
              const standaloneDecision = resolvePhoenixExecutionRoute(standaloneStatus, "");

              if (standaloneDecision.route === "option2_local") {
                const unlocked = await readUnlockedVaultSeed();
                if (unlocked) {
                  const built = await buildPhoenixPerpOrderTransaction({
                    ownerWallet: unlocked.publicKey,
                    signerWallet: unlocked.publicKey,
                    order: msg.order,
                  });
                  const signed = await signWireTransactionWithSeed(
                    built.transactionBase64,
                    unlocked.seed32,
                  );
                  const signature = await sendSignedWireTransaction(signed.signedTransactionBase64);

                  await broadcastTradeCalloutIfInRoom({
                    action: msg.order.orderType === "limit" ? "limit" : "opened",
                    isLong: msg.order.isLong,
                    price: msg.order.limitPriceUsd ?? msg.order.markPriceUsd ?? 0,
                    marketSymbol: normalizeBaseSymbol(msg.order.symbol) || msg.order.symbol,
                  });
                  void refreshPipWalletStatus(true);

                  sendResponse({
                    ok: true,
                    phoenixExecution: {
                      status: "submitted",
                      route: "option2_local",
                      signature,
                      routeReason: standaloneDecision.reason,
                      message: `Executed 1-click via imported Phoenix key (${msg.order.isLong ? "LONG" : "SHORT"} ${msg.order.sizeBase} ${msg.order.symbol}).`,
                    },
                  });
                  return;
                }
              }
            }

            const ownerWallet = await resolveMainWalletAddress({
              allowInteractiveConnect: true,
              venue: "phoenix",
              title: `Phoenix ${msg.order.isLong ? "LONG" : "SHORT"} ${msg.order.symbol}`,
              summary: "Connect your main Solana wallet to sign your Phoenix Perps order.",
            });

            if (!ownerWallet) {
              sendResponse({
                ok: true,
                phoenixExecution: {
                  status: "needs_wallet",
                  route: "option1_wallet",
                  message:
                    "Connect Phantom, Solflare, or Backpack to execute Phoenix Perps orders from PiP.",
                },
              });
              return;
            }

            // Refresh status if never checked or stale (>20s)
            const curStatus = (await getSessionState()).pipWallet;
            const statusStale =
              curStatus.lastCheckedAtMs === null ||
              Date.now() - curStatus.lastCheckedAtMs > 20_000 ||
              curStatus.phoenixOwnerWallet !== ownerWallet;
            const pipStatus = statusStale ? await refreshPipWalletStatus(true) : curStatus;

            const decision = resolvePhoenixExecutionRoute(pipStatus, ownerWallet);

            if (decision.route === "option2_local") {
              const unlocked = await readUnlockedVaultSeed();
              if (!unlocked) {
                await refreshPipWalletStatus(false);
                sendResponse({
                  ok: false,
                  error: "PiP session key locked. Unlock it or retry to sign via Wallet Signer.",
                });
                return;
              }

              const built = await buildPhoenixPerpOrderTransaction({
                ownerWallet,
                signerWallet: unlocked.publicKey,
                order: msg.order,
              });
              const signed = await signWireTransactionWithSeed(
                built.transactionBase64,
                unlocked.seed32,
              );
              const signature = await sendSignedWireTransaction(signed.signedTransactionBase64);

              await broadcastTradeCalloutIfInRoom({
                action: msg.order.orderType === "limit" ? "limit" : "opened",
                isLong: msg.order.isLong,
                price: msg.order.limitPriceUsd ?? msg.order.markPriceUsd ?? 0,
                marketSymbol: normalizeBaseSymbol(msg.order.symbol) || msg.order.symbol,
              });
              void refreshPipWalletStatus(true);

              sendResponse({
                ok: true,
                phoenixExecution: {
                  status: "submitted",
                  route: "option2_local",
                  signature,
                  routeReason: decision.reason,
                  message: `Executed 1-click via Phoenix Session Key (${msg.order.isLong ? "LONG" : "SHORT"} ${msg.order.sizeBase} ${msg.order.symbol}).`,
                },
              });
              return;
            }

            // Default Option 1: Non-custodial main wallet signer (works even with phoenix.trade closed!)
            if (pipStatus.phoenixTraderExists === false) {
              sendResponse({
                ok: true,
                phoenixExecution: {
                  status: "needs_trader_account",
                  route: "option1_wallet",
                  routeReason: decision.reason,
                  message:
                    "No Phoenix trader account found for this wallet yet — make your first USDC deposit on phoenix.trade, then trade directly from PiP.",
                },
              });
              return;
            }

            const built = await buildPhoenixPerpOrderTransaction({
              ownerWallet,
              signerWallet: ownerWallet,
              order: msg.order,
            });

            const signOutcome = await requestWalletViaOption1({
              mode: "sign_tx",
              venue: "phoenix",
              title: built.title,
              summary: built.summary,
              transactionBase64: built.transactionBase64,
              sendDirectly: true,
              expectedWallet: ownerWallet,
              preferExistingTab: true,
            });

            if (signOutcome.error) {
              sendResponse({ ok: false, error: signOutcome.error });
              return;
            }

            let signature = signOutcome.signature ?? null;
            if (!signature && signOutcome.signedTransactionBase64) {
              signature = await sendSignedWireTransaction(signOutcome.signedTransactionBase64);
            }

            await broadcastTradeCalloutIfInRoom({
              action: msg.order.orderType === "limit" ? "limit" : "opened",
              isLong: msg.order.isLong,
              price: msg.order.limitPriceUsd ?? msg.order.markPriceUsd ?? 0,
              marketSymbol: normalizeBaseSymbol(msg.order.symbol) || msg.order.symbol,
            });

            sendResponse({
              ok: true,
              phoenixExecution: {
                status: "submitted",
                route: "option1_wallet",
                signature,
                routeReason: decision.reason,
                message: `Signed & submitted via Wallet Signer (${msg.order.isLong ? "LONG" : "SHORT"} ${msg.order.sizeBase} ${msg.order.symbol}).`,
              },
            });
            return;
          }

          case "JUPITER_FETCH_5M_ROUNDS": {
            const jupiterRounds = await fetchJupiter5mRounds();
            sendResponse({ ok: true, jupiterRounds });
            return;
          }

          case "JUPITER_FETCH_EVENTS": {
            const jupiterEvents = await fetchJupiterEvents({
              category: msg.category,
              query: msg.query,
            });
            sendResponse({ ok: true, jupiterEvents });
            return;
          }

          case "JUPITER_QUOTE_5M_ORDER": {
            // Always quote balance-agnostically (dummy pubkey) so live payout previews never throw "Insufficient funds"
            const built = await buildJupiterOrder({
              ownerPubkey: undefined,
              marketId: msg.marketId,
              isYes: msg.isYes ?? true,
              depositUsd: msg.depositUsd,
            });
            sendResponse({ ok: true, jupiterQuote: built.quote });
            return;
          }

          case "JUPITER_PLACE_5M_BET": {
            const curStatus = (await getSessionState()).pipWallet;
            const shouldRefreshPip =
              curStatus.configured &&
              curStatus.unlocked &&
              (curStatus.lastCheckedAtMs === null ||
                Date.now() - curStatus.lastCheckedAtMs > 15_000);
            const pipStatus = shouldRefreshPip ? await refreshPipWalletStatus(true) : curStatus;
            const decision = resolveJupiterExecutionRoute(pipStatus, msg.depositUsd);
            const orderIsYes = msg.isYes ?? true;
            const displayDirection = msg.outcomeLabel
              ? `${orderIsYes ? "YES" : "NO"} · ${msg.outcomeLabel}`
              : `${msg.isUp ? "UP" : "DOWN"} · ${msg.symbol}`;

            // Option 2 Fast Path: Topped-up & unlocked local PiP Quick Wallet (<300ms, zero popups!)
            if (decision.route === "option2_local") {
              const unlocked = await readUnlockedVaultSeed();
              if (!unlocked) {
                await refreshPipWalletStatus(false);
                sendResponse({
                  ok: false,
                  error: "PiP Quick Wallet locked. Unlock it or retry via Wallet Signer.",
                });
                return;
              }

              const built = await buildJupiterOrder({
                ownerPubkey: unlocked.publicKey,
                marketId: msg.marketId,
                isYes: orderIsYes,
                depositUsd: msg.depositUsd,
              });

              if (!built.transactionBase64) {
                sendResponse({
                  ok: true,
                  jupiterBet: {
                    quote: built.quote,
                    status: "quoted_only",
                    route: "option2_local",
                    routeReason: decision.reason,
                    message:
                      "Jupiter could not build a transaction for the PiP Quick Wallet — verify USDC balance and retry.",
                    jupiterUrl: msg.jupiterUrl,
                  },
                });
                return;
              }

              const signed = await signWireTransactionWithSeed(
                built.transactionBase64,
                unlocked.seed32,
              );
              let signature: string | null = signed.signature;
              if (built.executionContext) {
                const exec = await executeJupiterSignedOrder({
                  signedTransactionBase64: signed.signedTransactionBase64,
                  executionContext: built.executionContext,
                });
                signature = exec.signature ?? signature;
              } else {
                signature = await sendSignedWireTransaction(signed.signedTransactionBase64);
              }

              void refreshPipWalletStatus(true);

              sendResponse({
                ok: true,
                jupiterBet: {
                  signature,
                  quote: built.quote,
                  status: "submitted",
                  route: "option2_local",
                  routeReason: decision.reason,
                  message: `Placed 1-click Jupiter ${displayDirection} via PiP Quick Wallet!`,
                  jupiterUrl: msg.jupiterUrl,
                },
              });
              return;
            }

            // Default Option 1: Zero-custody Companion Wallet Signer (works even when phoenix.trade is closed!)
            const ownerPubkey = await resolveMainWalletAddress({
              allowInteractiveConnect: true,
              venue: "jupiter",
              title: `Jupiter Predict · ${displayDirection}`,
              summary: "Connect your Solana wallet to place this Jupiter prediction.",
            });

            const built = await buildJupiterOrder({
              ownerPubkey: ownerPubkey || undefined,
              marketId: msg.marketId,
              isYes: orderIsYes,
              depositUsd: msg.depositUsd,
            });

            if (!ownerPubkey) {
              sendResponse({
                ok: true,
                jupiterBet: {
                  quote: built.quote,
                  status: "needs_wallet",
                  route: "option1_wallet",
                  routeReason: decision.reason,
                  message:
                    "Connect Phantom, Solflare, or Backpack (or top up your PiP Quick Wallet) to place this Jupiter prediction.",
                  jupiterUrl: msg.jupiterUrl,
                },
              });
              return;
            }

            const gasCheckStatus =
              pipStatus.phoenixOwnerWallet !== ownerPubkey ||
              pipStatus.mainWalletSolBalance === null
                ? await refreshPipWalletStatus(true)
                : pipStatus;
            const gasReadiness = checkJupiterOrderGasReadiness(
              gasCheckStatus,
              ownerPubkey,
              msg.depositUsd,
            );
            if (!gasReadiness.ready) {
              sendResponse({
                ok: false,
                error:
                  gasReadiness.blocker ?? "Main wallet needs ~0.001 SOL for Solana network fees.",
              });
              return;
            }

            if (!built.transactionBase64) {
              sendResponse({
                ok: true,
                jupiterBet: {
                  quote: built.quote,
                  status: "quoted_only",
                  route: "option1_wallet",
                  routeReason: decision.reason,
                  message:
                    "Quote ready — ensure your wallet holds enough USDC and retry or open on Jupiter.",
                  jupiterUrl: msg.jupiterUrl,
                },
              });
              return;
            }

            const sendDirectly = !built.executionContext;
            const signOutcome = await requestWalletViaOption1({
              mode: "sign_tx",
              venue: "jupiter",
              title: `Jupiter Predict · ${displayDirection}`,
              summary: `Stake $${msg.depositUsd.toFixed(2)} USDC on ${displayDirection} · Est. payout $${built.quote.payoutUsd.toFixed(2)}.`,
              transactionBase64: built.transactionBase64,
              sendDirectly,
              expectedWallet: ownerPubkey,
              preferExistingTab: true,
            });

            if (signOutcome.error) {
              sendResponse({ ok: false, error: signOutcome.error });
              return;
            }

            let signature: string | null = signOutcome.signature ?? null;
            if (!sendDirectly && signOutcome.signedTransactionBase64) {
              const exec = await executeJupiterSignedOrder({
                signedTransactionBase64: signOutcome.signedTransactionBase64,
                executionContext: built.executionContext,
              });
              signature = exec.signature;
            } else if (sendDirectly && !signature && signOutcome.signedTransactionBase64) {
              signature = await sendSignedWireTransaction(signOutcome.signedTransactionBase64);
            }

            void refreshPipWalletStatus(true);

            sendResponse({
              ok: true,
              jupiterBet: {
                signature,
                quote: built.quote,
                status: "submitted",
                route: "option1_wallet",
                routeReason: decision.reason,
                message: signature
                  ? `Signed & placed Jupiter ${displayDirection} via Wallet Signer!`
                  : `Jupiter ${displayDirection} order sent.`,
                jupiterUrl: msg.jupiterUrl,
              },
            });
            return;
          }

          case "JUPITER_FETCH_POSITIONS": {
            const prefs = await getPreferences();
            const pipStatus = (await getSessionState()).pipWallet;
            const owners = Array.from(
              new Set(
                [msg.ownerPubkey, prefs.walletAddress, pipStatus.publicKey]
                  .map((v) => (v ?? "").trim())
                  .filter((v) => isValidSolanaAddress(v)),
              ),
            );
            if (owners.length === 0) {
              sendResponse({ ok: true, jupiterPositions: [] });
              return;
            }
            const lists = await Promise.all(
              owners.map((owner) => fetchJupiterPositions(owner).catch(() => [])),
            );
            const seen = new Set<string>();
            const merged = lists
              .flat()
              .filter((pos) => {
                if (seen.has(pos.id)) return false;
                seen.add(pos.id);
                return true;
              })
              .sort((a, b) => Number(b.claimable) - Number(a.claimable));
            sendResponse({ ok: true, jupiterPositions: merged });
            return;
          }

          case "JUPITER_FETCH_TRADING_STATUS": {
            const jupiterTradingStatus = await fetchJupiterTradingStatus();
            sendResponse({ ok: true, jupiterTradingStatus });
            return;
          }

          case "JUPITER_FETCH_PROFILE": {
            const prefs = await getPreferences();
            const pipStatus = (await getSessionState()).pipWallet;
            const owners = Array.from(
              new Set(
                [msg.ownerPubkey, prefs.walletAddress, pipStatus.publicKey]
                  .map((v) => (v ?? "").trim())
                  .filter((v) => isValidSolanaAddress(v)),
              ),
            );
            if (owners.length === 0) {
              sendResponse({ ok: true, jupiterProfile: null });
              return;
            }
            const profiles = await Promise.all(
              owners.map((owner) => fetchJupiterProfile(owner).catch(() => null)),
            );
            const jupiterProfile = mergeJupiterProfiles(profiles);
            sendResponse({ ok: true, jupiterProfile });
            return;
          }

          case "JUPITER_CLAIM_POSITION": {
            const positionPubkey = msg.positionPubkey.trim();
            if (!positionPubkey) {
              sendResponse({ ok: false, error: "Missing Jupiter position address to claim." });
              return;
            }
            const [prefs, session] = await Promise.all([getPreferences(), getSessionState()]);
            const pipStatus = session.pipWallet;
            const requestedOwner = (msg.ownerPubkey ?? "").trim();
            const isSessionOwned = Boolean(
              pipStatus.configured &&
              pipStatus.publicKey &&
              requestedOwner &&
              requestedOwner === pipStatus.publicKey,
            );

            if (isSessionOwned) {
              const unlocked = await readUnlockedVaultSeed();
              if (!unlocked || unlocked.publicKey !== pipStatus.publicKey) {
                sendResponse({
                  ok: false,
                  error:
                    "Unlock your 1-Click Session Key with Passkey to claim this winning position.",
                });
                return;
              }
              const freshPip =
                pipStatus.solBalance === null ? await refreshPipWalletStatus(true) : pipStatus;
              if (freshPip.solBalance !== null && freshPip.solBalance < MIN_OPTION2_SOL_GAS / 10) {
                sendResponse({
                  ok: false,
                  error:
                    "1-Click Session Key needs ~0.001 SOL gas to submit this claim. Top up SOL gas in Settings.",
                });
                return;
              }
              const built = await buildJupiterClaimTransaction({
                positionPubkey,
                ownerPubkey: unlocked.publicKey,
              });
              if (!built.transactionBase64) {
                sendResponse({
                  ok: false,
                  error: "Jupiter did not return a claim transaction for this position.",
                });
                return;
              }
              const signed = await signWireTransactionWithSeed(
                built.transactionBase64,
                unlocked.seed32,
              );
              let signature: string | null = signed.signature;
              if (built.executionContext) {
                const exec = await executeJupiterSignedOrder({
                  signedTransactionBase64: signed.signedTransactionBase64,
                  executionContext: built.executionContext,
                });
                signature = exec.signature ?? signature;
              } else {
                signature = await sendSignedWireTransaction(signed.signedTransactionBase64);
              }
              await new Promise((r) => setTimeout(r, 1_500));
              await refreshPipWalletStatus(true);
              const state = await getFullSnapshot();
              const payout = built.payoutUsd ?? msg.payoutUsd ?? null;
              sendResponse({
                ok: true,
                state,
                jupiterClaim: {
                  signature,
                  positionPubkey,
                  route: "option2_local",
                  payoutUsd: payout,
                  message: payout
                    ? `Claimed $${payout.toFixed(2)} USDC via 1-Click!`
                    : "Claimed winning Jupiter payout via 1-Click!",
                },
              });
              return;
            }

            const ownerPubkey =
              (requestedOwner && isValidSolanaAddress(requestedOwner) ? requestedOwner : "") ||
              (await resolveMainWalletAddress({
                allowInteractiveConnect: true,
                venue: "jupiter",
                title: "Claim Jupiter Payout",
                summary:
                  "Connect your main Solana wallet to claim your winning Jupiter prediction payout.",
              }));
            if (!ownerPubkey) {
              sendResponse({
                ok: false,
                error: "Connect your Solana wallet first to claim this payout.",
              });
              return;
            }

            const freshPip =
              pipStatus.phoenixOwnerWallet !== ownerPubkey ||
              pipStatus.mainWalletSolBalance === null
                ? await refreshPipWalletStatus(true)
                : pipStatus;
            const gasCheck = checkJupiterOrderGasReadiness(
              { ...freshPip, unlocked: false },
              ownerPubkey,
              0,
            );
            if (!gasCheck.ready) {
              sendResponse({
                ok: false,
                error: gasCheck.blocker ?? "Main wallet needs ~0.001 SOL for Solana network fees.",
              });
              return;
            }

            const built = await buildJupiterClaimTransaction({
              positionPubkey,
              ownerPubkey,
            });
            if (!built.transactionBase64) {
              sendResponse({
                ok: false,
                error: "Jupiter did not return a claim transaction for this position.",
              });
              return;
            }

            const payout = built.payoutUsd ?? msg.payoutUsd ?? null;
            const sendDirectly = !built.executionContext;
            const signOutcome = await requestWalletViaOption1({
              mode: "sign_tx",
              venue: "jupiter",
              title: payout ? `Claim $${payout.toFixed(2)} USDC` : "Claim Jupiter Payout",
              summary: payout
                ? `Claim $${payout.toFixed(2)} USDC winning prediction payout to your wallet.`
                : "Claim your winning Jupiter prediction payout to your wallet.",
              transactionBase64: built.transactionBase64,
              sendDirectly,
              expectedWallet: ownerPubkey,
              preferExistingTab: true,
            });

            if (signOutcome.error) {
              sendResponse({ ok: false, error: signOutcome.error });
              return;
            }

            let signature: string | null = signOutcome.signature ?? null;
            if (!sendDirectly && signOutcome.signedTransactionBase64) {
              const exec = await executeJupiterSignedOrder({
                signedTransactionBase64: signOutcome.signedTransactionBase64,
                executionContext: built.executionContext,
              });
              signature = exec.signature;
            } else if (sendDirectly && !signature && signOutcome.signedTransactionBase64) {
              signature = await sendSignedWireTransaction(signOutcome.signedTransactionBase64);
            }

            await new Promise((r) => setTimeout(r, 1_500));
            await refreshPipWalletStatus(true);
            const state = await getFullSnapshot();
            sendResponse({
              ok: true,
              state,
              jupiterClaim: {
                signature,
                positionPubkey,
                route: "option1_wallet",
                payoutUsd: payout,
                message: payout
                  ? `Claimed $${payout.toFixed(2)} USDC to ${prefs.walletAddress ? "your wallet" : "Main Wallet"}!`
                  : "Claimed winning Jupiter payout!",
              },
            });
            return;
          }

          case "JUPITER_TOPUP_SESSION_WALLET": {
            const vault = await readEncryptedVaultRecord();
            if (!vault) {
              sendResponse({
                ok: false,
                error: "Create a 1-Click Session Key first before topping up.",
              });
              return;
            }

            const ownerWallet = await resolveMainWalletAddress({
              allowInteractiveConnect: true,
              venue: "jupiter",
              title: "Top Up 1-Click Session Key",
              summary:
                "Connect your Main Wallet to fund your 1-Click Session Key with USDC and SOL gas.",
            });
            if (!ownerWallet) {
              sendResponse({
                ok: false,
                error: "Connect your Main Wallet first to top up your 1-Click Session Key.",
              });
              return;
            }

            const curPip = (await getSessionState()).pipWallet;
            const stale =
              curPip.phoenixOwnerWallet !== ownerWallet ||
              curPip.mainWalletSolBalance === null ||
              curPip.mainWalletUsdcBalance === null ||
              curPip.lastCheckedAtMs === null ||
              Date.now() - curPip.lastCheckedAtMs > 15_000;
            const freshPip = stale ? await refreshPipWalletStatus(true) : curPip;

            const solGasAmount = msg.includeSolGas
              ? (msg.solGasAmount ?? DEFAULT_SESSION_TOPUP_SOL_GAS)
              : 0;
            const readiness = checkJupiterTopUpReadiness(freshPip, ownerWallet, {
              usdcAmount: msg.usdcAmount,
              includeSolGas: msg.includeSolGas,
              solGasAmount,
            });
            if (!readiness.ready) {
              sendResponse({
                ok: false,
                error: readiness.blocker ?? "Main wallet is not ready for this top-up.",
              });
              return;
            }

            const built = await buildSessionTopUpTransaction({
              ownerWallet,
              sessionWallet: vault.publicKey,
              usdcAmount: msg.usdcAmount,
              solGasAmount,
            });

            const signOutcome = await requestWalletViaOption1({
              mode: "sign_tx",
              venue: "jupiter",
              title: built.title,
              summary: built.summary,
              transactionBase64: built.transactionBase64,
              sendDirectly: true,
              expectedWallet: ownerWallet,
              preferExistingTab: true,
            });

            if (signOutcome.error) {
              sendResponse({ ok: false, error: signOutcome.error });
              return;
            }

            let signature = signOutcome.signature ?? "";
            if (!signature && signOutcome.signedTransactionBase64) {
              signature = await sendSignedWireTransaction(signOutcome.signedTransactionBase64);
            }
            if (!signature) {
              sendResponse({ ok: false, error: "Wallet did not return a transaction signature." });
              return;
            }

            await new Promise((r) => setTimeout(r, 1_800));
            await refreshPipWalletStatus(true);
            const state = await getFullSnapshot();
            sendResponse({
              ok: true,
              state,
              jupiterTransfer: {
                direction: "topup",
                signature,
                usdcAmount: built.usdcAmount,
                solAmount: built.solAmount,
                message: `Topped up 1-Click key (${[
                  built.usdcAmount > 0 ? `$${built.usdcAmount.toFixed(2)} USDC` : null,
                  built.solAmount > 0 ? `${built.solAmount.toFixed(4)} SOL` : null,
                ]
                  .filter(Boolean)
                  .join(" + ")}).`,
              },
            });
            return;
          }

          case "JUPITER_WITHDRAW_SESSION_WALLET": {
            const unlocked = await readUnlockedVaultSeed();
            if (!unlocked) {
              sendResponse({
                ok: false,
                error: "Unlock your 1-Click Session Key with Passkey before withdrawing.",
              });
              return;
            }

            const destinationWallet = await resolveMainWalletAddress({
              allowInteractiveConnect: true,
              venue: "jupiter",
              title: "Connect Destination Main Wallet",
              summary: "Connect your Main Wallet to receive funds from your 1-Click Session Key.",
            });
            if (!destinationWallet) {
              sendResponse({
                ok: false,
                error: "Connect your Main Wallet first as the withdrawal destination.",
              });
              return;
            }

            const freshPip = await refreshPipWalletStatus(true);
            const readiness = checkJupiterWithdrawReadiness(freshPip, destinationWallet, {
              usdcAmount: msg.usdcAmount,
              sweepSol: Boolean(msg.sweepSol),
            });
            if (!readiness.ready) {
              sendResponse({
                ok: false,
                error: readiness.blocker ?? "1-Click Session Key is not ready to withdraw.",
              });
              return;
            }

            const built = await buildSessionWithdrawTransaction({
              sessionWallet: unlocked.publicKey,
              destinationWallet,
              usdcAmount: msg.usdcAmount,
              sweepSol: Boolean(msg.sweepSol),
              sessionSolBalance: freshPip.solBalance ?? 0,
              keepSolGasReserve: Boolean(msg.keepSolGasReserve),
            });

            const signed = await signWireTransactionWithSeed(
              built.transactionBase64,
              unlocked.seed32,
            );
            const signature = await sendSignedWireTransaction(signed.signedTransactionBase64);

            await new Promise((r) => setTimeout(r, 1_800));
            await refreshPipWalletStatus(true);
            const state = await getFullSnapshot();
            sendResponse({
              ok: true,
              state,
              jupiterTransfer: {
                direction: "withdraw",
                signature,
                usdcAmount: built.usdcAmount,
                solAmount: built.solAmount,
                message: `Withdrew ${[
                  built.usdcAmount > 0 ? `$${built.usdcAmount.toFixed(2)} USDC` : null,
                  built.solAmount > 0 ? `${built.solAmount.toFixed(4)} SOL` : null,
                ]
                  .filter(Boolean)
                  .join(" + ")} back to Main Wallet.`,
              },
            });
            return;
          }

          case "FETCH_ASSET_CATALOG": {
            const assetCatalog = await refreshAssetCatalog(Boolean(msg.force));
            sendResponse({ ok: true, ...(assetCatalog ? { assetCatalog } : {}) });
            return;
          }

          case "FETCH_ASSET_ICON_DATA_URL": {
            const iconDataUrl = await fetchAssetIconAsDataUrl(msg.url);
            sendResponse({ ok: true, iconDataUrl });
            return;
          }

          case "CLEAR_ERROR": {
            const state = await updateSessionState((prev) => ({ ...prev, error: null }), {
              pushToTabs: true,
            });
            sendResponse({ ok: true, state });
            return;
          }

          case "CLEAR_VOICE_ERROR": {
            const state = await updateSessionState(
              (prev) =>
                prev.voice.error ? { ...prev, voice: { ...prev.voice, error: null } } : null,
              { pushToTabs: true },
            );
            sendResponse({ ok: true, state });
            return;
          }
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : "Unexpected extension error.";
        if (shouldPersistErrorToRoomSession(msg.type)) {
          const state = await updateSessionState(
            (prev) => ({ ...prev, busy: false, error: message }),
            { pushToTabs: true },
          );
          sendResponse({ ok: false, error: message, state });
        } else {
          sendResponse({ ok: false, error: message });
        }
      }
    })();

    return true;
  },
);
