import type {
  BackgroundToOffscreenMessage,
  OffscreenToBackgroundMessage,
} from "../shared/extensionMessages";
import { javaHashCode } from "../shared/identicon";
import { normalizeBaseSymbol } from "../shared/roomReducer";
import type { RoomSocketCommand } from "../shared/roomTypes";
import {
  detectPhoenixTradeCallout,
  fetchPhoenixMarkets,
  fetchPhoenixTraderPositions,
  isValidSolanaAddress,
  mapPhoenixSubaccountsToPositions,
  PHOENIX_WS_URL,
  toSyncedRoomPosition,
  type PhoenixMarketMeta,
  type PhoenixPositionInfo,
  type RawPhoenixSubaccountSnapshot,
} from "../venues/phoenix/phoenixApi";
import { RealtimeVoiceClient } from "./voiceClient";

function notifyBackground(msg: OffscreenToBackgroundMessage): void {
  void chrome.runtime.sendMessage(msg).catch(() => {});
}

// --- Room WebSocket state ---
let activeGeneration = 0;
let roomSocket: WebSocket | null = null;
let roomPingTimer: number | null = null;
let roomReconnectTimer: number | null = null;
let roomReconnectDelay = 1_500;
let roomSession: {
  sessionGeneration: number;
  roomBaseUrl: string;
  roomId: string;
  participantToken: string;
  participantId: string;
  avatarSeed: number;
  marketSymbol: string;
  walletAddress: string;
  sharePosition: boolean;
  hidePositionSize: boolean;
} | null = null;

// --- Phoenix Market & Trader WebSocket state ---
let phoenixSocket: WebSocket | null = null;
let phoenixReconnectTimer: number | null = null;
let phoenixMarkets = new Map<string, PhoenixMarketMeta>();
let latestMids: Record<string, number> = {};
let lastKnownPositions = new Map<string, PhoenixPositionInfo>();
let lastSyncedPosSignature = "";
let subscribedAuthority = "";
let midsFlushTimer: number | null = null;

const voiceClient = new RealtimeVoiceClient({
  onStateChange: (voice) => {
    const sess = roomSession;
    if (!sess) return;
    notifyBackground({
      type: "OFFSCREEN_VOICE_STATE",
      sessionGeneration: sess.sessionGeneration,
      voice,
    });
  },
  onNeedsMicPermission: () => {
    const sess = roomSession;
    if (!sess) return;
    notifyBackground({
      type: "OFFSCREEN_VOICE_NEEDS_MIC_PERMISSION",
      sessionGeneration: sess.sessionGeneration,
    });
  },
});

function toWsBase(httpBase: string): string {
  const clean = httpBase.trim().replace(/\/+$/, "");
  if (clean.startsWith("https://")) return `wss://${clean.slice("https://".length)}`;
  if (clean.startsWith("http://")) return `ws://${clean.slice("http://".length)}`;
  return clean;
}

function sendRoomCommand(command: RoomSocketCommand): void {
  if (!roomSocket || roomSocket.readyState !== WebSocket.OPEN) return;
  try {
    roomSocket.send(JSON.stringify(command));
  } catch {
    // Reconnect loop handles closed sockets
  }
}

function disconnectRoomSocket(): void {
  if (roomPingTimer !== null) {
    window.clearInterval(roomPingTimer);
    roomPingTimer = null;
  }
  if (roomReconnectTimer !== null) {
    window.clearTimeout(roomReconnectTimer);
    roomReconnectTimer = null;
  }
  if (roomSocket) {
    const s = roomSocket;
    roomSocket = null;
    s.onopen = null;
    s.onmessage = null;
    s.onclose = null;
    s.onerror = null;
    try {
      s.close(1000, "Disconnected");
    } catch {}
  }
}

function connectRoomSocket(): void {
  disconnectRoomSocket();
  const sess = roomSession;
  if (!sess) return;
  const gen = sess.sessionGeneration;

  const wsUrl = `${toWsBase(sess.roomBaseUrl)}/rooms/v1/${encodeURIComponent(sess.roomId)}/ws?token=${encodeURIComponent(sess.participantToken)}`;
  const ws = new WebSocket(wsUrl);
  roomSocket = ws;

  ws.onopen = () => {
    if (roomSocket !== ws || roomSession?.sessionGeneration !== gen) return;
    roomReconnectDelay = 1_500;
    notifyBackground({
      type: "OFFSCREEN_ROOM_CONNECTED",
      sessionGeneration: gen,
      connected: true,
    });
    roomPingTimer = window.setInterval(() => {
      sendRoomCommand({ type: "ping" });
    }, 20_000);
    syncCurrentSelfPosition(false);
  };

  ws.onmessage = (event) => {
    if (roomSocket !== ws || roomSession?.sessionGeneration !== gen) return;
    try {
      const parsed = JSON.parse(String(event.data)) as Record<string, unknown>;
      if (parsed.type === "snapshot" && typeof parsed.ownerId === "string" && roomSession) {
        const symbol =
          typeof parsed.marketSymbol === "string"
            ? normalizeBaseSymbol(parsed.marketSymbol)
            : typeof parsed.marketId === "string"
              ? normalizeBaseSymbol(parsed.marketId)
              : roomSession.marketSymbol;
        if (symbol && symbol !== roomSession.marketSymbol) {
          roomSession.marketSymbol = symbol;
          updatePhoenixSubscriptions();
        }
      }
      if (parsed.type === "market_changed" && roomSession) {
        const nextSym =
          typeof parsed.marketSymbol === "string"
            ? normalizeBaseSymbol(parsed.marketSymbol)
            : typeof parsed.marketId === "string"
              ? normalizeBaseSymbol(parsed.marketId)
              : "";
        if (nextSym) {
          roomSession.marketSymbol = nextSym;
          lastSyncedPosSignature = "";
          updatePhoenixSubscriptions();
          syncCurrentSelfPosition(false);
        }
      }
      if (parsed.type === "force_mute") {
        void voiceClient.setMuted(true);
      }
      notifyBackground({
        type: "OFFSCREEN_ROOM_EVENT",
        sessionGeneration: gen,
        event: parsed,
      });
    } catch {
      // Ignore malformed server frame
    }
  };

  ws.onclose = (ev) => {
    if (roomSocket !== ws) return;
    roomSocket = null;
    if (roomPingTimer !== null) {
      window.clearInterval(roomPingTimer);
      roomPingTimer = null;
    }
    if (roomSession?.sessionGeneration !== gen) return;

    notifyBackground({
      type: "OFFSCREEN_ROOM_CONNECTED",
      sessionGeneration: gen,
      connected: false,
    });

    if (ev.code === 4001) {
      roomSession = null;
      notifyBackground({
        type: "OFFSCREEN_ROOM_CLOSED",
        sessionGeneration: gen,
        reason: "room_ended",
      });
      return;
    }
    if (ev.code === 4003) {
      roomSession = null;
      notifyBackground({
        type: "OFFSCREEN_ROOM_CLOSED",
        sessionGeneration: gen,
        reason: "kicked",
      });
      return;
    }
    if (ev.code === 1008) {
      roomSession = null;
      notifyBackground({
        type: "OFFSCREEN_ROOM_CLOSED",
        sessionGeneration: gen,
        reason: "unauthorized",
      });
      return;
    }

    if (roomSession && roomSession.sessionGeneration === gen) {
      const wait = roomReconnectDelay;
      roomReconnectDelay = Math.min(15_000, roomReconnectDelay * 2);
      roomReconnectTimer = window.setTimeout(() => {
        if (roomSession?.sessionGeneration === gen) connectRoomSocket();
      }, wait);
    }
  };

  ws.onerror = () => {
    // Handled by onclose reconnect loop
  };
}

function sendPhoenixSub(type: "subscribe" | "unsubscribe", subscription: Record<string, unknown>): void {
  if (!phoenixSocket || phoenixSocket.readyState !== WebSocket.OPEN) return;
  try {
    phoenixSocket.send(JSON.stringify({ type, subscription }));
  } catch {}
}

function updatePhoenixSubscriptions(): void {
  const sess = roomSession;
  if (!phoenixSocket || phoenixSocket.readyState !== WebSocket.OPEN || !sess) return;

  const targetAuth = isValidSolanaAddress(sess.walletAddress) ? sess.walletAddress.trim() : "";
  if (subscribedAuthority && subscribedAuthority !== targetAuth) {
    sendPhoenixSub("unsubscribe", {
      channel: "traderState",
      authority: subscribedAuthority,
      traderPdaIndex: 0,
    });
    subscribedAuthority = "";
    lastKnownPositions.clear();
    syncCurrentSelfPosition(false);
  }
  if (targetAuth && subscribedAuthority !== targetAuth) {
    sendPhoenixSub("subscribe", {
      channel: "traderState",
      authority: targetAuth,
      traderPdaIndex: 0,
    });
    subscribedAuthority = targetAuth;
    void refreshTraderPositionsSnapshot(targetAuth, sess.sessionGeneration);
  }
}

async function refreshTraderPositionsSnapshot(authority: string, gen: number): Promise<void> {
  try {
    if (phoenixMarkets.size === 0) {
      phoenixMarkets = await fetchPhoenixMarkets();
    }
    const positions = await fetchPhoenixTraderPositions(authority, phoenixMarkets, latestMids);
    if (roomSession?.sessionGeneration !== gen) return;
    lastKnownPositions = positions;
    syncCurrentSelfPosition(false);
  } catch {
    // Non-fatal; WS traderState will still populate when active
  }
}

function syncCurrentSelfPosition(emitCalloutOnDelta: boolean, previous?: PhoenixPositionInfo): void {
  const sess = roomSession;
  if (!sess) return;

  const symbol = normalizeBaseSymbol(sess.marketSymbol);
  const current = symbol ? lastKnownPositions.get(symbol) : undefined;

  if (!sess.sharePosition || !current) {
    if (lastSyncedPosSignature !== "null") {
      lastSyncedPosSignature = "null";
      sendRoomCommand({ type: "sync_position", position: null });
    }
  } else {
    const payload = toSyncedRoomPosition(
      current,
      sess.participantId,
      sess.avatarSeed,
      sess.hidePositionSize,
    );
    const sig = JSON.stringify(payload);
    if (sig !== lastSyncedPosSignature) {
      lastSyncedPosSignature = sig;
      sendRoomCommand({ type: "sync_position", position: payload });
    }
  }

  if (emitCalloutOnDelta && sess.sharePosition && symbol) {
    const mark = latestMids[symbol] ?? 0;
    const callout = detectPhoenixTradeCallout(previous, current, mark);
    if (callout) {
      sendRoomCommand({
        type: "trade_callout",
        action: callout.action,
        isLong: callout.isLong,
        price: callout.price,
        leverage: callout.leverage,
        ...(callout.pnlPercent !== undefined ? { pnlPercent: callout.pnlPercent } : {}),
        marketSymbol: callout.symbol,
      });
    }
  }
}

function disconnectPhoenixSocket(): void {
  if (phoenixReconnectTimer !== null) {
    window.clearTimeout(phoenixReconnectTimer);
    phoenixReconnectTimer = null;
  }
  if (midsFlushTimer !== null) {
    window.clearTimeout(midsFlushTimer);
    midsFlushTimer = null;
  }
  subscribedAuthority = "";
  if (phoenixSocket) {
    const s = phoenixSocket;
    phoenixSocket = null;
    s.onopen = null;
    s.onmessage = null;
    s.onclose = null;
    s.onerror = null;
    try {
      s.close(1000, "Disconnected");
    } catch {}
  }
}

function connectPhoenixSocket(): void {
  disconnectPhoenixSocket();
  const sess = roomSession;
  if (!sess) return;
  const gen = sess.sessionGeneration;

  if (phoenixMarkets.size === 0) {
    void fetchPhoenixMarkets()
      .then((m) => {
        phoenixMarkets = m;
      })
      .catch(() => {});
  }

  const ws = new WebSocket(PHOENIX_WS_URL);
  phoenixSocket = ws;

  ws.onopen = () => {
    if (phoenixSocket !== ws || roomSession?.sessionGeneration !== gen) return;
    sendPhoenixSub("subscribe", { channel: "allMids" });
    updatePhoenixSubscriptions();
  };

  ws.onmessage = (event) => {
    if (phoenixSocket !== ws || roomSession?.sessionGeneration !== gen) return;
    let payload: Record<string, unknown>;
    try {
      payload = JSON.parse(String(event.data)) as Record<string, unknown>;
    } catch {
      return;
    }
    const channel = payload.channel;
    if (channel === "allMids" && payload.mids && typeof payload.mids === "object") {
      const midsObj = payload.mids as Record<string, unknown>;
      for (const [k, v] of Object.entries(midsObj)) {
        const num = Number(v);
        if (Number.isFinite(num) && num > 0) {
          latestMids[k.toUpperCase()] = num;
        }
      }
      if (midsFlushTimer === null) {
        midsFlushTimer = window.setTimeout(() => {
          midsFlushTimer = null;
          if (roomSession?.sessionGeneration !== gen) return;
          notifyBackground({
            type: "OFFSCREEN_MARK_PRICES",
            sessionGeneration: gen,
            mids: { ...latestMids },
          });
          if (roomSession.sharePosition && lastKnownPositions.size > 0) {
            const sym = normalizeBaseSymbol(roomSession.marketSymbol);
            const pos = lastKnownPositions.get(sym);
            const mark = latestMids[sym];
            if (pos && mark) {
              const dir = pos.isLong ? 1 : -1;
              pos.roePercent = ((mark - pos.entryPrice) / pos.entryPrice) * dir * pos.leverage * 100;
            }
          }
        }, 1_500);
      }
    } else if (channel === "traderState") {
      const sym = roomSession ? normalizeBaseSymbol(roomSession.marketSymbol) : "";
      const prevForSymbol = sym ? lastKnownPositions.get(sym) : undefined;
      const subaccounts = Array.isArray(payload.subaccounts)
        ? (payload.subaccounts as RawPhoenixSubaccountSnapshot[])
        : null;
      if (subaccounts && subaccounts.length > 0) {
        lastKnownPositions = mapPhoenixSubaccountsToPositions(
          subaccounts,
          phoenixMarkets,
          latestMids,
        );
        syncCurrentSelfPosition(payload.messageType !== "snapshot", prevForSymbol);
      } else if (Array.isArray(payload.deltas) && roomSession?.walletAddress) {
        const wallet = roomSession.walletAddress;
        void fetchPhoenixTraderPositions(wallet, phoenixMarkets, latestMids)
          .then((nextMap) => {
            if (roomSession?.sessionGeneration !== gen) return;
            lastKnownPositions = nextMap;
            syncCurrentSelfPosition(true, prevForSymbol);
          })
          .catch(() => {});
      }
    }
  };

  ws.onclose = () => {
    if (phoenixSocket !== ws) return;
    phoenixSocket = null;
    subscribedAuthority = "";
    if (roomSession?.sessionGeneration === gen) {
      phoenixReconnectTimer = window.setTimeout(() => {
        if (roomSession?.sessionGeneration === gen) connectPhoenixSocket();
      }, 3_000);
    }
  };
}

const OFFSCREEN_COMMAND_TYPES = new Set([
  "OFFSCREEN_CONNECT_ROOM",
  "OFFSCREEN_DISCONNECT_ROOM",
  "OFFSCREEN_SEND_COMMAND",
  "OFFSCREEN_UPDATE_PHOENIX_CONTEXT",
  "OFFSCREEN_VOICE_CONNECT",
  "OFFSCREEN_VOICE_SET_MUTED",
  "OFFSCREEN_VOICE_DISCONNECT",
]);

chrome.runtime.onMessage.addListener(
  (rawMsg: BackgroundToOffscreenMessage, _sender, sendResponse) => {
    if (!rawMsg || typeof rawMsg.type !== "string" || !OFFSCREEN_COMMAND_TYPES.has(rawMsg.type)) {
      return;
    }

    (async () => {
      switch (rawMsg.type) {
        case "OFFSCREEN_CONNECT_ROOM": {
          if (rawMsg.sessionGeneration < activeGeneration) {
            sendResponse({ ok: true });
            return;
          }
          activeGeneration = rawMsg.sessionGeneration;
          const participantId = rawMsg.participantId;
          roomSession = {
            sessionGeneration: rawMsg.sessionGeneration,
            roomBaseUrl: rawMsg.roomBaseUrl,
            roomId: rawMsg.roomId,
            participantToken: rawMsg.participantToken,
            participantId,
            avatarSeed: javaHashCode(participantId),
            marketSymbol: normalizeBaseSymbol(rawMsg.marketSymbol) || rawMsg.marketSymbol,
            walletAddress: rawMsg.walletAddress,
            sharePosition: rawMsg.sharePosition,
            hidePositionSize: rawMsg.hidePositionSize,
          };
          lastSyncedPosSignature = "";
          connectRoomSocket();
          connectPhoenixSocket();
          sendResponse({ ok: true });
          return;
        }

        case "OFFSCREEN_DISCONNECT_ROOM": {
          if (rawMsg.sessionGeneration < activeGeneration) {
            sendResponse({ ok: true });
            return;
          }
          activeGeneration = rawMsg.sessionGeneration;
          roomSession = null;
          lastKnownPositions.clear();
          lastSyncedPosSignature = "";
          disconnectRoomSocket();
          disconnectPhoenixSocket();
          await voiceClient.disconnect();
          sendResponse({ ok: true });
          return;
        }

        case "OFFSCREEN_SEND_COMMAND": {
          sendRoomCommand(rawMsg.command);
          sendResponse({ ok: true });
          return;
        }

        case "OFFSCREEN_UPDATE_PHOENIX_CONTEXT": {
          if (roomSession && roomSession.sessionGeneration === rawMsg.sessionGeneration) {
            roomSession.marketSymbol =
              normalizeBaseSymbol(rawMsg.marketSymbol) || rawMsg.marketSymbol;
            roomSession.walletAddress = rawMsg.walletAddress;
            roomSession.sharePosition = rawMsg.sharePosition;
            roomSession.hidePositionSize = rawMsg.hidePositionSize;
            updatePhoenixSubscriptions();
            syncCurrentSelfPosition(false);
          }
          sendResponse({ ok: true });
          return;
        }

        case "OFFSCREEN_VOICE_CONNECT": {
          if (!roomSession || roomSession.sessionGeneration !== rawMsg.sessionGeneration) {
            sendResponse({ ok: true });
            return;
          }
          await voiceClient.connect(rawMsg.authToken, rawMsg.startMuted);
          sendResponse({ ok: true });
          return;
        }

        case "OFFSCREEN_VOICE_SET_MUTED": {
          await voiceClient.setMuted(rawMsg.muted);
          sendResponse({ ok: true });
          return;
        }

        case "OFFSCREEN_VOICE_DISCONNECT": {
          await voiceClient.disconnect();
          sendResponse({ ok: true });
          return;
        }
      }
    })();

    return true;
  },
);

notifyBackground({ type: "OFFSCREEN_READY" });
