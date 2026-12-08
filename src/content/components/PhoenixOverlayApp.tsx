import React, { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  AlertCircle,
  Check,
  ChevronDown,
  Copy,
  Crosshair,
  GripVertical,
  LogOut,
  Mic,
  MicOff,
  PictureInPicture2,
  Sparkles,
  X,
} from "lucide-react";
import { PIP_FULL_HEIGHT, PIP_FULL_WIDTH } from "../../background/autoPipPolicy";
import { CALOVAN_ROOM_BASE_URL } from "../../shared/endpoints";
import type { OrderPrefillRequest, OrderPrefillResult } from "../../shared/extensionMessages";
import {
  formatPrice,
  formatSignedPercent,
  roomParticipantDisplayLabel,
} from "../../shared/identicon";
import { formatRoomInviteUrl, parseRoomInvite } from "../../shared/roomInvite";
import { shouldCloseRoomOnLeave } from "../../shared/roomReducer";
import {
  ROOM_REACTIONS,
  type ChartTimeframe,
  type RoomViewport,
  type SyncedChartDrawing,
} from "../../shared/roomTypes";
import { AssetIcon } from "../../ui/AssetIcon";
import { CalovanAppShell } from "../../ui/CalovanAppShell";
import { GoLiveIcon } from "../../ui/GoLiveIcon";
import { GlassSurface } from "../../ui/liquidGlass/components";
import {
  animated,
  SPRING_POP,
  SPRING_SHEET,
  SPRING_SNAPPY,
  useSpring,
  useTransition,
} from "../../ui/motion";
import { PhoenixPipTerminal } from "../../ui/PhoenixPipTerminal";
import { RoomAvatarStack } from "../../ui/RoomAvatar";
import { useDocumentPip } from "../../ui/useDocumentPip";
import { useExtensionState } from "../../ui/useExtensionState";
import { phoenixSiteAdapter } from "../../venues/phoenix/phoenixAdapter";
import type { TvSyncStatePayload } from "../tradingViewBridge";

function clampPosition(left: number, top: number, width: number, height: number) {
  const maxLeft = Math.max(8, window.innerWidth - width - 8);
  const maxTop = Math.max(8, window.innerHeight - height - 8);
  return {
    left: Math.max(8, Math.min(left, maxLeft)),
    top: Math.max(8, Math.min(top, maxTop)),
  };
}

interface PhoenixOverlayAppProps {
  cssText?: string;
}

export const PhoenixOverlayApp: React.FC<PhoenixOverlayAppProps> = ({ cssText }) => {
  const [marketSymbol, setMarketSymbol] = useState<string>(
    () => phoenixSiteAdapter.parseMarketFromUrl(window.location.href)?.marketSymbol ?? "SOL",
  );
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [reactionsOpen, setReactionsOpen] = useState(false);
  const [laserEnabled, setLaserEnabled] = useState(false);
  const [copiedInvite, setCopiedInvite] = useState(false);
  const [startingRoom, setStartingRoom] = useState(false);
  const [leavingRoom, setLeavingRoom] = useState(false);
  const copiedInviteTimerRef = useRef<number | null>(null);
  const [prefillToast, setPrefillToast] = useState<OrderPrefillResult | null>(null);
  const [urlInviteCode, setUrlInviteCode] = useState<string | null>(
    () => parseRoomInvite(window.location.href)?.roomId ?? null,
  );
  const [liveAnnouncement, setLiveAnnouncement] = useState("");
  const [viewportSize, setViewportSize] = useState(() => ({
    width: window.innerWidth,
    height: window.innerHeight,
  }));
  const [pillWidth, setPillWidth] = useState(248);

  // Accessible draggable floating bar position (always clamped inside current viewport)
  const [barPos, setBarPos] = useState<{ left: number; top: number }>(() => ({
    left: Math.max(16, window.innerWidth - 360),
    top: 14,
  }));
  const [dragging, setDragging] = useState(false);
  const barRef = useRef<HTMLDivElement | null>(null);
  const pillRef = useRef<HTMLDivElement | null>(null);
  const dragOffsetRef = useRef({ x: 0, y: 0 });

  const runPrefill = useCallback(
    async (prefill: OrderPrefillRequest): Promise<OrderPrefillResult> => {
      const result = await phoenixSiteAdapter.prefillOrderForm(prefill);
      setPrefillToast(result);
      setTimeout(() => {
        setPrefillToast((prev) => (prev === result ? null : prev));
      }, 6_500);
      return result;
    },
    [],
  );

  const signJupiterTxFromPage = useCallback(
    (params: {
      transactionBase64: string;
      sendDirectly: boolean;
    }): Promise<{
      signedTransactionBase64?: string;
      signature?: string;
      walletAddress?: string;
      error?: string;
    }> => {
      return new Promise((resolve) => {
        const requestId = `jup-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
        const timer = window.setTimeout(() => {
          window.removeEventListener("message", onMsg);
          resolve({ error: "Wallet signing timed out." });
        }, 60_000);
        const onMsg = (event: MessageEvent) => {
          if (event.source !== window || event.origin !== window.location.origin) return;
          const data = event.data as {
            source?: string;
            type?: string;
            requestId?: string;
            signedTransactionBase64?: string;
            signature?: string;
            walletAddress?: string;
            error?: string;
          } | null;
          if (
            !data ||
            data.source !== "calovan-page-bridge" ||
            data.type !== "SIGN_JUPITER_TX_RESULT" ||
            data.requestId !== requestId
          ) {
            return;
          }
          window.clearTimeout(timer);
          window.removeEventListener("message", onMsg);
          resolve({
            signedTransactionBase64: data.signedTransactionBase64,
            signature: data.signature,
            walletAddress: data.walletAddress,
            error: data.error,
          });
        };
        window.addEventListener("message", onMsg);
        window.postMessage(
          {
            source: "calovan-content",
            type: "SIGN_JUPITER_TX",
            requestId,
            transactionBase64: params.transactionBase64,
            sendDirectly: params.sendDirectly,
          },
          window.location.origin,
        );
      });
    },
    [],
  );

  const detectWalletFromPage = useCallback((): Promise<string | null> => {
    return new Promise((resolve) => {
      const requestId = `w-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
      const timer = window.setTimeout(() => {
        window.removeEventListener("message", onMsg);
        resolve(null);
      }, 1_000);
      const onMsg = (event: MessageEvent) => {
        if (event.source !== window || event.origin !== window.location.origin) return;
        const data = event.data as {
          source?: string;
          type?: string;
          requestId?: string;
          address?: string | null;
        } | null;
        if (
          !data ||
          data.source !== "calovan-page-bridge" ||
          data.type !== "WALLET_RESULT" ||
          data.requestId !== requestId
        ) {
          return;
        }
        window.clearTimeout(timer);
        window.removeEventListener("message", onMsg);
        resolve(data.address ?? null);
      };
      window.addEventListener("message", onMsg);
      window.postMessage(
        { source: "calovan-content", type: "READ_WALLET", requestId },
        window.location.origin,
      );
    });
  }, []);

  const { snapshot, sendMessage } = useExtensionState("phoenix-overlay", {
    onPrefillOrderForm: (prefill) => runPrefill(prefill),
    onSignJupiterTx: signJupiterTxFromPage,
    onReadWalletFromTab: detectWalletFromPage,
  });

  // Silently auto-detect an already-connected Phoenix page wallet (no manual Detect button needed)
  const autoDetectedWalletRef = useRef<string | null>(null);
  useEffect(() => {
    if (snapshot.preferences.walletAddress.trim()) return;
    let cancelled = false;

    const tryAutoDetect = async () => {
      const detected = await detectWalletFromPage();
      if (cancelled || !detected || autoDetectedWalletRef.current === detected) return;
      autoDetectedWalletRef.current = detected;
      await sendMessage({ type: "LINK_WALLET", walletAddress: detected });
    };

    void tryAutoDetect();
    const hydrateTimer = window.setTimeout(() => void tryAutoDetect(), 1_600);
    const onFocus = () => void tryAutoDetect();
    const onVis = () => {
      if (document.visibilityState === "visible") void tryAutoDetect();
    };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVis);
    return () => {
      cancelled = true;
      window.clearTimeout(hydrateTimer);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [snapshot.preferences.walletAddress, detectWalletFromPage, sendMessage]);

  const autoOpenedDocPipRef = useRef(false);

  const pip = useDocumentPip({
    width: PIP_FULL_WIDTH,
    height: PIP_FULL_HEIGHT,
    title: `${snapshot.room?.marketSymbol || marketSymbol} · Calovan`,
    cssText,
  });

  // Notify service worker when Document PiP opens/closes to prevent duplicate auto-PiP windows
  useEffect(() => {
    void sendMessage({ type: "SET_DOCUMENT_PIP_OPEN", open: pip.isOpen });
    if (!pip.isOpen) {
      autoOpenedDocPipRef.current = false;
    }
  }, [pip.isOpen, sendMessage]);

  const prevRoomIdRef = useRef<string | null>(snapshot.room?.roomId ?? null);
  useEffect(() => {
    const nextRoomId = snapshot.room?.roomId ?? null;
    const enteredRoom = !prevRoomIdRef.current && Boolean(nextRoomId);
    prevRoomIdRef.current = nextRoomId;
    if (enteredRoom) {
      setDrawerOpen(false);
      setReactionsOpen(false);
    }
    setStartingRoom(false);
    setLeavingRoom(false);
    setCopiedInvite(false);
  }, [snapshot.room?.roomId]);

  useEffect(() => {
    return () => {
      if (copiedInviteTimerRef.current !== null) {
        window.clearTimeout(copiedInviteTimerRef.current);
      }
    };
  }, []);

  const handleCopyRoomInvite = useCallback(async () => {
    const activeRoom = snapshot.room;
    if (!activeRoom) return;
    const inviteUrl = formatRoomInviteUrl(activeRoom.roomId, CALOVAN_ROOM_BASE_URL, "phoenix");
    try {
      await navigator.clipboard.writeText(inviteUrl);
      setCopiedInvite(true);
      setLiveAnnouncement("Room invite link copied.");
      if (copiedInviteTimerRef.current !== null) {
        window.clearTimeout(copiedInviteTimerRef.current);
      }
      copiedInviteTimerRef.current = window.setTimeout(() => {
        setCopiedInvite(false);
        copiedInviteTimerRef.current = null;
      }, 1_600);
    } catch {}
  }, [snapshot.room]);

  const handleGoLive = useCallback(async () => {
    if (snapshot.room || snapshot.busy || startingRoom) return;
    setDrawerOpen(false);
    setStartingRoom(true);
    try {
      await sendMessage({
        type: "START_ROOM",
        marketId: marketSymbol,
        marketSymbol,
        venueId: "phoenix",
        timeframe: "FIVE_MINUTES",
      });
    } finally {
      setStartingRoom(false);
    }
  }, [snapshot.room, snapshot.busy, startingRoom, marketSymbol, sendMessage]);

  const handleLeaveOrCloseRoom = useCallback(async () => {
    const activeRoom = snapshot.room;
    if (!activeRoom || leavingRoom) return;
    const soloTrader = shouldCloseRoomOnLeave(activeRoom);
    setLeavingRoom(true);
    try {
      await sendMessage({ type: soloTrader ? "END_ROOM" : "LEAVE_ROOM" });
      setReactionsOpen(false);
    } finally {
      setLeavingRoom(false);
    }
  }, [snapshot.room, leavingRoom, sendMessage]);

  const handleToggleHeaderPip = useCallback(() => {
    if (pip.isOpen) {
      autoOpenedDocPipRef.current = false;
      pip.closePip();
      return;
    }
    autoOpenedDocPipRef.current = false;
    void pip.openPip({
      width: PIP_FULL_WIDTH,
      height: PIP_FULL_HEIGHT,
    });
  }, [pip]);

  // Path A: Register Chrome's MediaSession enterpictureinpicture strictly while in a Live Room
  useEffect(() => {
    const inRoom = Boolean(snapshot.room);
    const followEnabled = snapshot.preferences.autoPipOnTabSwitch;
    if (
      !pip.supported ||
      !inRoom ||
      !followEnabled ||
      typeof navigator === "undefined" ||
      !("mediaSession" in navigator)
    ) {
      return;
    }
    try {
      if (typeof MediaMetadata !== "undefined" && snapshot.room) {
        navigator.mediaSession.metadata = new MediaMetadata({
          title: `${snapshot.room.marketSymbol} Live Room · ${snapshot.room.roomId}`,
          artist: "Calovan",
        });
      }
      (
        navigator.mediaSession as unknown as {
          setActionHandler?: (action: string, handler: (() => void) | null) => void;
        }
      ).setActionHandler?.("enterpictureinpicture", () => {
        autoOpenedDocPipRef.current = true;
        void pip.openPip({
          width: PIP_FULL_WIDTH,
          height: PIP_FULL_HEIGHT,
          title: `${snapshot.room?.marketSymbol || marketSymbol} · Calovan Live`,
        });
      });
    } catch {
      // Browser build does not support enterpictureinpicture action
    }
    return () => {
      try {
        (
          navigator.mediaSession as unknown as {
            setActionHandler?: (action: string, handler: (() => void) | null) => void;
          }
        ).setActionHandler?.("enterpictureinpicture", null);
      } catch {}
    };
  }, [
    pip.supported,
    pip.openPip,
    snapshot.room?.roomId,
    snapshot.room?.marketSymbol,
    snapshot.preferences.autoPipOnTabSwitch,
    marketSymbol,
  ]);

  // Auto-tuck away auto-opened Document PiP when returning to Phoenix or leaving the room
  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === "visible" && autoOpenedDocPipRef.current && pip.isOpen) {
        autoOpenedDocPipRef.current = false;
        pip.closePip();
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, [pip.isOpen, pip.closePip]);

  useEffect(() => {
    if (!snapshot.room && autoOpenedDocPipRef.current && pip.isOpen) {
      autoOpenedDocPipRef.current = false;
      pip.closePip();
    }
  }, [snapshot.room, pip.isOpen, pip.closePip]);

  // Listen to MAIN-world page bridge (URL transitions + native TradingView chart events)
  useEffect(() => {
    const onWindowMessage = (event: MessageEvent) => {
      if (event.source !== window || event.origin !== window.location.origin) return;
      const data = event.data as {
        source?: string;
        type?: string;
        url?: string;
        connected?: boolean;
        chartSymbol?: string | null;
        drawing?: SyncedChartDrawing;
        drawingId?: string | null;
        timeframe?: ChartTimeframe;
        viewport?: RoomViewport;
        timeMs?: number | null;
        price?: number | null;
      } | null;
      if (!data || data.source !== "calovan-page-bridge") return;

      switch (data.type) {
        case "URL_CHANGED": {
          if (data.url) {
            const ctx = phoenixSiteAdapter.parseMarketFromUrl(data.url);
            if (ctx) setMarketSymbol(ctx.marketSymbol);
            const invite = parseRoomInvite(data.url);
            if (invite) setUrlInviteCode(invite.roomId);
          }
          break;
        }
        case "TV_BRIDGE_STATUS": {
          break;
        }
        case "TV_DRAWING_UPSERT": {
          if (data.drawing) {
            void sendMessage({ type: "UPSERT_DRAWING", drawing: data.drawing });
          }
          break;
        }
        case "TV_DRAWING_REMOVE": {
          if (data.drawingId) {
            void sendMessage({ type: "REMOVE_DRAWING", drawingId: data.drawingId });
          }
          break;
        }
        case "TV_VIEWPORT_CHANGED": {
          if (data.viewport) {
            void sendMessage({
              type: "SEND_ROOM_COMMAND",
              command: {
                type: "sync_viewport",
                viewport: data.viewport,
              },
            });
          }
          break;
        }
        case "TV_TIMEFRAME_CHANGED": {
          if (data.timeframe) {
            void sendMessage({
              type: "SEND_ROOM_COMMAND",
              command: {
                type: "sync_viewport",
                viewport: {
                  timeframe: data.timeframe,
                  updatedAtMs: Date.now(),
                },
              },
            });
          }
          break;
        }
        case "TV_POINTER_MOVE": {
          void sendMessage({
            type: "SEND_ROOM_COMMAND",
            command: {
              type: "pointer_move",
              timeMs: data.timeMs ?? null,
              price: data.price ?? null,
            },
          });
          break;
        }
        case "TV_EDITING_LOCK": {
          void sendMessage({
            type: "SEND_ROOM_COMMAND",
            command: {
              type: "editing_lock",
              drawingId: data.drawingId ?? null,
            },
          });
          break;
        }
        case "TV_STOP_FOLLOWING": {
          void sendMessage({ type: "SET_FOLLOW_PRESENTER", following: false });
          break;
        }
      }
    };

    window.addEventListener("message", onWindowMessage);
    window.postMessage(
      { source: "calovan-content", type: "TV_REQUEST_STATUS" },
      window.location.origin,
    );
    return () => window.removeEventListener("message", onWindowMessage);
  }, [sendMessage]);

  // Turn off laser mode cleanly if leaving room
  useEffect(() => {
    if (!snapshot.room && laserEnabled) {
      setLaserEnabled(false);
    }
  }, [snapshot.room, laserEnabled]);

  // Push live room state into MAIN-world TradingView bridge whenever room/prices/laser change
  useEffect(() => {
    const room = snapshot.room;
    const activeMark = snapshot.markPrices[(room?.marketSymbol || marketSymbol).toUpperCase()] ?? 0;

    const payload: TvSyncStatePayload = {
      pageMarketSymbol: marketSymbol,
      markPrice: activeMark,
      laserEnabled: Boolean(room) && laserEnabled,
      room: room
        ? {
            roomId: room.roomId,
            marketSymbol: room.marketSymbol,
            participantId: room.participantId,
            presenterId: room.presenterId,
            isHost: room.isHost,
            hostOnlyDraw: room.hostOnlyDraw,
            followingPresenter: room.followingPresenter,
            viewport: room.viewport,
            participants: room.participants,
            drawings: room.drawings,
            positions: room.positions,
            editingLocks: room.editingLocks,
            laserPointers: room.laserPointers,
          }
        : null,
    };

    window.postMessage(
      { source: "calovan-content", type: "TV_SYNC_STATE", payload },
      window.location.origin,
    );
  }, [snapshot.room, snapshot.markPrices, marketSymbol, laserEnabled]);

  // Re-clamp bar on BOTH window resize AND bar/pill content resize (e.g., entering room or opening Side Panel)
  const reclampBar = useCallback(() => {
    setViewportSize({ width: window.innerWidth, height: window.innerHeight });
    const pillEl = pillRef.current ?? barRef.current;
    if (!pillEl) return;
    const r = pillEl.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return;
    const nextW = Math.round(r.width);
    setPillWidth((prev) => (prev === nextW ? prev : nextW));
    setBarPos((prev) => clampPosition(prev.left, prev.top, r.width, r.height));
  }, []);

  useEffect(() => {
    window.addEventListener("resize", reclampBar);
    const obs =
      typeof ResizeObserver === "function" ? new ResizeObserver(() => reclampBar()) : null;
    if (obs && pillRef.current) obs.observe(pillRef.current);
    reclampBar();
    return () => {
      window.removeEventListener("resize", reclampBar);
      obs?.disconnect();
    };
  }, [reclampBar]);

  // Pointer & keyboard drag handlers on dedicated drag handle button
  const handleDragPointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    const el = pillRef.current ?? barRef.current;
    if (e.button !== 0 || !el) return;
    const rect = el.getBoundingClientRect();
    dragOffsetRef.current = { x: e.clientX - rect.left, y: e.clientY - rect.top };
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragging(true);
  };

  const handleDragPointerMove = (e: React.PointerEvent<HTMLButtonElement>) => {
    const el = pillRef.current ?? barRef.current;
    if (!e.currentTarget.hasPointerCapture(e.pointerId) || !el) return;
    const rect = el.getBoundingClientRect();
    setBarPos(
      clampPosition(
        e.clientX - dragOffsetRef.current.x,
        e.clientY - dragOffsetRef.current.y,
        rect.width,
        rect.height,
      ),
    );
  };

  const handleDragLostCapture = () => {
    setDragging(false);
  };

  const handleDragKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    const el = pillRef.current ?? barRef.current;
    if (!el) return;
    const step = 18;
    const rect = el.getBoundingClientRect();
    let dx = 0;
    let dy = 0;
    let label = "";
    if (e.key === "ArrowLeft") {
      dx = -step;
      label = "moved left";
    } else if (e.key === "ArrowRight") {
      dx = step;
      label = "moved right";
    } else if (e.key === "ArrowUp") {
      dy = -step;
      label = "moved up";
    } else if (e.key === "ArrowDown") {
      dy = step;
      label = "moved down";
    } else {
      return;
    }
    e.preventDefault();
    setBarPos((prev) => clampPosition(prev.left + dx, prev.top + dy, rect.width, rect.height));
    setLiveAnnouncement(`Calovan bar ${label}`);
    setTimeout(() => setLiveAnnouncement(""), 1_000);
  };

  const { room, voice } = snapshot;
  const pillOnLeftHalf = barPos.left + pillWidth / 2 < viewportSize.width / 2;
  const drawerMaxHeight = Math.max(240, Math.min(620, viewportSize.height - barPos.top - 72));
  const responsivePanelWidth = Math.min(344, Math.max(260, viewportSize.width - 16));
  const idealStackLeft = barPos.left + (pillWidth - responsivePanelWidth) / 2;
  const maxStackLeft = Math.max(8, viewportSize.width - responsivePanelWidth - 8);
  const clampedStackLeft = Math.max(8, Math.min(idealStackLeft, maxStackLeft));
  const stackOffsetX = Math.round(clampedStackLeft - barPos.left);
  const stackAlign: "flex-start" | "center" | "flex-end" =
    clampedStackLeft > idealStackLeft + 12
      ? "flex-start"
      : clampedStackLeft < idealStackLeft - 12
        ? "flex-end"
        : "center";
  const originX = Math.max(
    24,
    Math.min(responsivePanelWidth - 24, Math.round(barPos.left + pillWidth / 2 - clampedStackLeft)),
  );
  const anchorOrigin = `${originX}px top`;

  const barSpring = useSpring({
    left: barPos.left,
    top: barPos.top,
    immediate: dragging,
    config: SPRING_SNAPPY,
  });

  const inviteBannerTransition = useTransition(!room && urlInviteCode ? urlInviteCode : null, {
    from: { opacity: 0, y: -8, scale: 0.95 },
    enter: { opacity: 1, y: 0, scale: 1 },
    leave: { opacity: 0, y: -6, scale: 0.96 },
    config: SPRING_SNAPPY,
  });

  const voiceErrorTransition = useTransition(
    room && voice.error && !drawerOpen ? voice.error : null,
    {
      from: { opacity: 0, y: -6, scale: 0.96 },
      enter: { opacity: 1, y: 0, scale: 1 },
      leave: { opacity: 0, y: -5, scale: 0.96 },
      config: SPRING_SNAPPY,
    },
  );

  const reactionTrayTransition = useTransition(Boolean(room && reactionsOpen), {
    from: { opacity: 0, y: -6, scale: 0.92 },
    enter: { opacity: 1, y: 0, scale: 1 },
    leave: { opacity: 0, y: -5, scale: 0.94 },
    config: SPRING_POP,
  });

  const calloutTransition = useTransition(room?.activeCalloutBanner ?? null, {
    keys: (item) => item?.id ?? "none",
    from: { opacity: 0, x: pillOnLeftHalf ? -14 : 14, scale: 0.96 },
    enter: { opacity: 1, x: 0, scale: 1 },
    leave: { opacity: 0, x: pillOnLeftHalf ? -10 : 10, scale: 0.96 },
    config: SPRING_POP,
  });

  const reactionChipTransitions = useTransition(room ? room.reactions : [], {
    keys: (rx) => rx.id,
    from: { opacity: 0, y: 8, scale: 0.84 },
    enter: { opacity: 1, y: 0, scale: 1 },
    leave: { opacity: 0, y: -8, scale: 0.92 },
    config: SPRING_POP,
  });

  const prefillToastTransition = useTransition(prefillToast, {
    from: { opacity: 0, y: -8, scale: 0.96 },
    enter: { opacity: 1, y: 0, scale: 1 },
    leave: { opacity: 0, y: -6, scale: 0.96 },
    config: SPRING_SNAPPY,
  });

  const drawerTransition = useTransition(drawerOpen, {
    from: { opacity: 0, y: -10, scale: 0.95 },
    enter: { opacity: 1, y: 0, scale: 1 },
    leave: { opacity: 0, y: -8, scale: 0.96 },
    config: { ...SPRING_SHEET, clamp: true },
  });

  return (
    <>
      {/* Visually hidden polite live region for keyboard drag announcements */}
      <div
        aria-live="polite"
        style={{
          position: "fixed",
          width: 1,
          height: 1,
          overflow: "hidden",
          clipPath: "inset(50%)",
        }}
      >
        {liveAnnouncement}
      </div>

      {/* Floating Room Bar Anchor (sized strictly to the pill so opening panels never shifts it) */}
      <animated.div
        ref={barRef}
        style={{
          position: "fixed",
          left: barSpring.left,
          top: barSpring.top,
          zIndex: 2147483645,
          width: "fit-content",
          maxWidth: "calc(100vw - 16px)",
        }}
      >
        {/* Main Floating Liquid Glass Pill (refracts live Phoenix candles via liquidglass.dev) */}
        <GlassSurface
          ref={pillRef}
          radius={999}
          refraction={16}
          bezel={0.72}
          blur={5}
          specular={0.56}
          tone={room?.connected ? "lime" : "obsidian"}
          style={{
            height: 44,
            padding: "0 8px 0 6px",
          }}
        >
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 8,
              height: 44,
            }}
          >
            {/* Accessible Drag Handle */}
            <button
              type="button"
              aria-label="Move Calovan bar. Use arrow keys to move."
              onPointerDown={handleDragPointerDown}
              onPointerMove={handleDragPointerMove}
              onLostPointerCapture={handleDragLostCapture}
              onKeyDown={handleDragKeyDown}
              style={{
                width: 24,
                height: 28,
                border: "none",
                borderRadius: 999,
                background: "transparent",
                color: "#8B8D89",
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                cursor: dragging ? "grabbing" : "grab",
                touchAction: "none",
                WebkitUserSelect: "none",
                userSelect: "none",
                padding: 0,
              }}
            >
              <GripVertical size={14} />
            </button>

            {!room ? (
              <>
                <button
                  type="button"
                  className="cal-pill-btn cal-btn-primary"
                  disabled={snapshot.busy || startingRoom}
                  title={`Go live on ${marketSymbol}`}
                  onClick={() => void handleGoLive()}
                  style={{
                    height: 30,
                    padding: "0 11px 0 9px",
                    fontSize: 12.5,
                    gap: 5,
                    flexShrink: 0,
                  }}
                >
                  <GoLiveIcon size={14} />
                  <span>{snapshot.busy || startingRoom ? "Starting…" : "Go live"}</span>
                </button>
                <button
                  type="button"
                  title={drawerOpen ? "Hide drawer" : `Open ${marketSymbol} trade & predict drawer`}
                  onClick={() => setDrawerOpen((v) => !v)}
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 5,
                    background: "transparent",
                    border: "none",
                    padding: "0 4px 0 2px",
                    fontSize: 13,
                    fontWeight: 600,
                    color: "#F5F7FA",
                    cursor: "pointer",
                  }}
                >
                  <AssetIcon symbol={marketSymbol} size={15} />
                  <span>{marketSymbol}</span>
                  <ChevronDown
                    size={14}
                    color="#8B8D89"
                    style={{
                      transform: drawerOpen ? "rotate(180deg)" : "rotate(0deg)",
                      transition: "transform 180ms cubic-bezier(0.22, 1, 0.36, 1)",
                    }}
                  />
                </button>
                {pip.supported && (
                  <button
                    type="button"
                    title={
                      pip.isOpen
                        ? "Close Phoenix Picture-in-Picture"
                        : "Open always-on-top Phoenix Picture-in-Picture"
                    }
                    onClick={handleToggleHeaderPip}
                    style={{
                      width: 30,
                      height: 30,
                      borderRadius: 999,
                      border: `1px solid ${pip.isOpen ? "#64D9E7" : "#2A2A2A"}`,
                      background: pip.isOpen ? "#232323" : "transparent",
                      color: pip.isOpen ? "#64D9E7" : "#A3A3A3",
                      display: "inline-flex",
                      alignItems: "center",
                      justifyContent: "center",
                    }}
                  >
                    <PictureInPicture2 size={14} />
                  </button>
                )}
              </>
            ) : (
              <>
                <button
                  type="button"
                  title={
                    copiedInvite
                      ? "Room invite link copied"
                      : `Click to copy invite link (${room.roomId})`
                  }
                  onClick={() => void handleCopyRoomInvite()}
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 7,
                    background: "transparent",
                    border: "none",
                    padding: "0 2px",
                    fontSize: 13,
                    fontWeight: 600,
                    color: copiedInvite ? "#C4F564" : "#F5F7FA",
                    cursor: "pointer",
                  }}
                >
                  <span className={room.connected ? "cal-dot-live" : "cal-dot-offline"} />
                  {copiedInvite ? (
                    <Check size={14} color="#C4F564" />
                  ) : (
                    <AssetIcon symbol={room.marketSymbol} size={16} />
                  )}
                  <span className="cal-tabular">
                    {copiedInvite ? "Copied invite" : `${room.marketSymbol} · ${room.roomId}`}
                  </span>
                </button>

                <RoomAvatarStack
                  participants={room.participants}
                  activeSpeakerId={voice.activeSpeakerId}
                  size={22}
                />

                {/* Mic Toggle */}
                {(() => {
                  const micHasNotice = voice.micMuted && Boolean(voice.error);
                  return (
                    <button
                      type="button"
                      title={
                        voice.error ? voice.error : voice.micMuted ? "Unmute voice" : "Mute voice"
                      }
                      onClick={() => void sendMessage({ type: "TOGGLE_MIC" })}
                      style={{
                        width: 30,
                        height: 30,
                        borderRadius: 999,
                        border: `1px solid ${
                          !voice.micMuted
                            ? "#C4F564"
                            : micHasNotice
                              ? "rgba(245, 185, 66, 0.72)"
                              : "#2A2A2A"
                        }`,
                        background: voice.micMuted ? "#232323" : "#C4F564",
                        color: !voice.micMuted ? "#0A0A0A" : micHasNotice ? "#F5B942" : "#F5F5F5",
                        display: "inline-flex",
                        alignItems: "center",
                        justifyContent: "center",
                      }}
                    >
                      {voice.micMuted ? <MicOff size={14} /> : <Mic size={14} />}
                    </button>
                  );
                })()}

                {/* Reactions Tray Button */}
                <button
                  type="button"
                  title="Quick room reactions"
                  onClick={() => setReactionsOpen((v) => !v)}
                  style={{
                    width: 30,
                    height: 30,
                    borderRadius: 999,
                    border: `1px solid ${reactionsOpen ? "#C4F564" : "#2A2A2A"}`,
                    background: reactionsOpen ? "#232323" : "transparent",
                    color: reactionsOpen ? "#C4F564" : "#A3A3A3",
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                  }}
                >
                  <Sparkles size={14} />
                </button>

                {/* Live Laser Pointer Toggle (directly on Phoenix's TradingView chart) */}
                <button
                  type="button"
                  title={
                    laserEnabled
                      ? "Disable laser pointer on TradingView"
                      : "Share live laser pointer on TradingView (or hold Alt)"
                  }
                  onClick={() => setLaserEnabled((v) => !v)}
                  style={{
                    width: 30,
                    height: 30,
                    borderRadius: 999,
                    border: `1px solid ${laserEnabled ? "#C4F564" : "#2A2A2A"}`,
                    background: laserEnabled ? "#232323" : "transparent",
                    color: laserEnabled ? "#C4F564" : "#A3A3A3",
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                  }}
                >
                  <Crosshair size={14} />
                </button>

                {/* Always-On-Top Phoenix Picture-in-Picture Toggle */}
                {pip.supported && (
                  <button
                    type="button"
                    title={
                      pip.isOpen
                        ? "Close Phoenix Picture-in-Picture"
                        : "Pop out always-on-top Phoenix PiP terminal"
                    }
                    onClick={handleToggleHeaderPip}
                    style={{
                      width: 30,
                      height: 30,
                      borderRadius: 999,
                      border: `1px solid ${pip.isOpen ? "#64D9E7" : "#2A2A2A"}`,
                      background: pip.isOpen ? "#232323" : "transparent",
                      color: pip.isOpen ? "#64D9E7" : "#A3A3A3",
                      display: "inline-flex",
                      alignItems: "center",
                      justifyContent: "center",
                    }}
                  >
                    <PictureInPicture2 size={14} />
                  </button>
                )}

                {/* Leave / Close Room directly on the top HUD bar */}
                {(() => {
                  const soloTrader = shouldCloseRoomOnLeave(room);
                  return (
                    <button
                      type="button"
                      disabled={leavingRoom}
                      title={soloTrader ? "Close room (you're the only trader here)" : "Leave room"}
                      aria-label={soloTrader ? "Close room" : "Leave room"}
                      onClick={() => void handleLeaveOrCloseRoom()}
                      style={{
                        width: 30,
                        height: 30,
                        borderRadius: 999,
                        border: "1px solid rgba(255, 118, 107, 0.38)",
                        background: "rgba(255, 118, 107, 0.1)",
                        color: "#FF766B",
                        display: "inline-flex",
                        alignItems: "center",
                        justifyContent: "center",
                        opacity: leavingRoom ? 0.5 : 1,
                        cursor: leavingRoom ? "wait" : "pointer",
                      }}
                    >
                      <LogOut size={13} />
                    </button>
                  );
                })()}

                {/* Drawer Expand */}
                <button
                  type="button"
                  title={drawerOpen ? "Collapse room drawer" : "Open room drawer"}
                  onClick={() => setDrawerOpen((v) => !v)}
                  style={{
                    width: 28,
                    height: 28,
                    borderRadius: 999,
                    border: "none",
                    background: "transparent",
                    color: "#A3A3A3",
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                  }}
                >
                  <ChevronDown
                    size={15}
                    style={{
                      transform: drawerOpen ? "rotate(180deg)" : "rotate(0deg)",
                      transition: "transform 180ms cubic-bezier(0.22, 1, 0.36, 1)",
                    }}
                  />
                </button>
              </>
            )}
          </div>
        </GlassSurface>

        {/* Out-of-flow Dropdown Stack positioned directly beneath the top pill */}
        <div
          style={{
            position: "absolute",
            top: "100%",
            left: stackOffsetX,
            width: responsivePanelWidth,
            display: "flex",
            flexDirection: "column",
            alignItems: stackAlign,
            pointerEvents: "none",
          }}
        >
          {/* Auto-detected Invite Banner from ?calovanRoom=CODE */}
          {inviteBannerTransition((anim, code) =>
            code ? (
              <animated.div
                style={{
                  marginTop: 8,
                  pointerEvents: "auto",
                  transformOrigin: anchorOrigin,
                  opacity: anim.opacity,
                  transform: anim.y.to(
                    (y) => `translate3d(0, ${y}px, 0) scale(${anim.scale.get()})`,
                  ),
                }}
              >
                <GlassSurface
                  radius={16}
                  refraction={14}
                  bezel={0.4}
                  blur={8}
                  tone="lime"
                  style={{ padding: "8px 12px" }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: 10, fontSize: 12 }}>
                    <span>
                      Invite detected: <strong className="cal-tabular">{code}</strong>
                    </span>
                    <button
                      type="button"
                      className="cal-pill-btn cal-btn-primary"
                      style={{ height: 28, padding: "0 12px", fontSize: 12 }}
                      onClick={() => {
                        setUrlInviteCode(null);
                        void sendMessage({
                          type: "JOIN_ROOM",
                          rawInvite: code,
                          venueId: "phoenix",
                        });
                      }}
                    >
                      Join room
                    </button>
                    <button
                      type="button"
                      className="cal-btn-ghost"
                      style={{ padding: 2 }}
                      onClick={() => setUrlInviteCode(null)}
                    >
                      <X size={14} />
                    </button>
                  </div>
                </GlassSurface>
              </animated.div>
            ) : null,
          )}

          {/* Compact Dismissible Voice Notice (e.g. one-time mic permission revoked) */}
          {voiceErrorTransition((anim, voiceErr) =>
            voiceErr ? (
              <animated.div
                style={{
                  marginTop: 8,
                  pointerEvents: "auto",
                  transformOrigin: anchorOrigin,
                  opacity: anim.opacity,
                  transform: anim.y.to(
                    (y) => `translate3d(0, ${y}px, 0) scale(${anim.scale.get()})`,
                  ),
                }}
              >
                <GlassSurface
                  radius={14}
                  refraction={12}
                  bezel={0.35}
                  blur={8}
                  tone="obsidian"
                  style={{
                    padding: "7px 10px",
                    border: "1px solid rgba(245, 185, 66, 0.42)",
                    width: Math.min(340, responsivePanelWidth),
                  }}
                >
                  <div
                    style={{
                      display: "flex",
                      alignItems: "flex-start",
                      gap: 8,
                      fontSize: 11.5,
                      lineHeight: 1.4,
                      color: "#F5D27A",
                    }}
                  >
                    <AlertCircle
                      size={13}
                      color="#F5B942"
                      style={{ flexShrink: 0, marginTop: 2 }}
                    />
                    <span style={{ flex: 1 }}>{voiceErr}</span>
                    <button
                      type="button"
                      aria-label="Dismiss voice notice"
                      className="cal-btn-ghost"
                      style={{ padding: 2, color: "#F5B942", flexShrink: 0 }}
                      onClick={() => void sendMessage({ type: "CLEAR_VOICE_ERROR" })}
                    >
                      <X size={13} />
                    </button>
                  </div>
                </GlassSurface>
              </animated.div>
            ) : null,
          )}

          {/* Quick Reaction Tray */}
          {reactionTrayTransition((anim, show) =>
            show ? (
              <animated.div
                style={{
                  marginTop: 8,
                  pointerEvents: "auto",
                  transformOrigin: anchorOrigin,
                  opacity: anim.opacity,
                  transform: anim.y.to(
                    (y) => `translate3d(0, ${y}px, 0) scale(${anim.scale.get()})`,
                  ),
                }}
              >
                <GlassSurface
                  radius={999}
                  refraction={14}
                  bezel={0.65}
                  blur={6}
                  style={{ padding: "6px 8px" }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                    {ROOM_REACTIONS.map((r) => (
                      <button
                        key={r.kind}
                        type="button"
                        className="cal-lg-chip"
                        style={{ height: 28, padding: "0 10px", fontSize: 12 }}
                        onClick={() => {
                          void sendMessage({ type: "SEND_REACTION", kind: r.kind });
                          setReactionsOpen(false);
                        }}
                      >
                        {r.label}
                      </button>
                    ))}
                  </div>
                </GlassSurface>
              </animated.div>
            ) : null,
          )}

          {/* Floating Live Trade Callout Banner */}
          {calloutTransition((anim, callout) => {
            if (!callout || !room) return null;
            const who = roomParticipantDisplayLabel(
              room.participants.find((p) => p.id === callout.participantId),
              callout.participantId,
            );
            return (
              <animated.div
                style={{
                  marginTop: 8,
                  pointerEvents: "auto",
                  transformOrigin: anchorOrigin,
                  opacity: anim.opacity,
                  transform: anim.x.to(
                    (x) => `translate3d(${x}px, 0, 0) scale(${anim.scale.get()})`,
                  ),
                }}
              >
                <GlassSurface
                  radius={18}
                  refraction={16}
                  bezel={0.35}
                  blur={8}
                  tone={callout.isLong ? "lime" : "coral"}
                  style={{
                    padding: "10px 12px 10px 10px",
                    width: Math.min(340, responsivePanelWidth),
                  }}
                >
                  <div style={{ display: "flex", gap: 10, alignItems: "stretch" }}>
                    <span
                      style={{
                        width: 3,
                        borderRadius: 999,
                        background: callout.isLong ? "#C4F564" : "#FF766B",
                        boxShadow: callout.isLong
                          ? "0 0 10px rgba(196,245,100,0.75)"
                          : "0 0 10px rgba(255,118,107,0.75)",
                        flexShrink: 0,
                      }}
                    />
                    <div
                      style={{
                        flex: 1,
                        display: "flex",
                        flexDirection: "column",
                        gap: 6,
                        fontSize: 12,
                      }}
                    >
                      <div
                        style={{
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                        }}
                      >
                        <strong>{who}</strong>
                        <span style={{ color: "#8B93A1", fontSize: 10 }}>Verified Callout</span>
                      </div>
                      <div className="cal-tabular" style={{ color: "#F5F7FA" }}>
                        {callout.action}{" "}
                        <strong style={{ color: callout.isLong ? "#C4F564" : "#FF766B" }}>
                          {callout.isLong ? "LONG" : "SHORT"}{" "}
                          {callout.marketSymbol || room.marketSymbol}
                        </strong>{" "}
                        @ {formatPrice(callout.price)}
                        {callout.leverage ? ` · ${callout.leverage}x` : ""}
                        {callout.pnlPercent !== undefined
                          ? ` (${formatSignedPercent(callout.pnlPercent)})`
                          : ""}
                      </div>
                      <button
                        type="button"
                        className="cal-pill-btn cal-btn-primary"
                        style={{ height: 28, fontSize: 12 }}
                        onClick={() =>
                          void runPrefill({
                            marketId: callout.marketSymbol || room.marketSymbol,
                            isLong: callout.isLong,
                            entryPrice: callout.price,
                            leverage: callout.leverage,
                          })
                        }
                      >
                        Apply on Phoenix
                      </button>
                    </div>
                  </div>
                </GlassSurface>
              </animated.div>
            );
          })}

          {/* Floating Reaction Chips */}
          {room && (
            <div
              style={{
                display: "flex",
                flexWrap: "wrap",
                justifyContent: stackAlign,
                gap: 6,
                maxWidth: responsivePanelWidth,
              }}
            >
              {reactionChipTransitions((anim, rx) => {
                const who = roomParticipantDisplayLabel(
                  room.participants.find((p) => p.id === rx.participantId),
                  rx.participantId,
                );
                const label = ROOM_REACTIONS.find((x) => x.kind === rx.kind)?.label ?? rx.kind;
                return (
                  <animated.span
                    className="cal-lg-chip"
                    style={{
                      marginTop: 8,
                      pointerEvents: "auto",
                      padding: "4px 10px",
                      fontSize: 12,
                      background: "rgba(15, 20, 28, 0.86)",
                      backdropFilter: "blur(14px)",
                      opacity: anim.opacity,
                      transform: anim.y.to(
                        (y) => `translate3d(0, ${y}px, 0) scale(${anim.scale.get()})`,
                      ),
                    }}
                  >
                    <strong style={{ color: "#C4F564" }}>{who}</strong> · {label}
                  </animated.span>
                );
              })}
            </div>
          )}

          {/* Order Prefill Feedback Toast */}
          {prefillToastTransition((anim, toast) =>
            toast ? (
              <animated.div
                style={{
                  marginTop: 8,
                  pointerEvents: "auto",
                  transformOrigin: anchorOrigin,
                  opacity: anim.opacity,
                  transform: anim.y.to(
                    (y) => `translate3d(0, ${y}px, 0) scale(${anim.scale.get()})`,
                  ),
                }}
              >
                <GlassSurface
                  radius={16}
                  refraction={14}
                  bezel={0.35}
                  blur={8}
                  tone="cyan"
                  style={{
                    padding: "10px 12px",
                    width: Math.min(332, responsivePanelWidth),
                  }}
                >
                  <div style={{ fontSize: 12, display: "flex", flexDirection: "column", gap: 6 }}>
                    <div
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center",
                      }}
                    >
                      <strong style={{ color: "#64D9E7" }}>Phoenix Ticket Updated</strong>
                      <button
                        type="button"
                        className="cal-btn-ghost"
                        style={{ padding: 2 }}
                        onClick={() => setPrefillToast(null)}
                      >
                        <X size={13} />
                      </button>
                    </div>
                    {toast.appliedFields.length > 0 && (
                      <div style={{ color: "#F5F7FA" }}>
                        Applied: {toast.appliedFields.join(" · ")}
                      </div>
                    )}
                    {toast.missingFields.length > 0 && (
                      <div style={{ color: "#A5AEBB", fontSize: 11 }}>
                        Set manually (or open TP/SL): {toast.missingFields.join(", ")}
                      </div>
                    )}
                    <div
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center",
                        gap: 6,
                      }}
                    >
                      <span style={{ color: "#8B93A1", fontSize: 11 }}>
                        Review size &amp; submit on Phoenix
                      </span>
                      <button
                        type="button"
                        className="cal-btn-ghost"
                        style={{
                          color: "#C4F564",
                          fontSize: 11,
                          display: "inline-flex",
                          alignItems: "center",
                          gap: 4,
                        }}
                        onClick={() => void navigator.clipboard.writeText(toast.fallbackCopyText)}
                      >
                        <Copy size={12} />
                        Copy levels
                      </button>
                    </div>
                  </div>
                </GlassSurface>
              </animated.div>
            ) : null,
          )}

          {/* Collapsible Calovan Liquid Glass Quick Popover */}
          {drawerTransition((anim, open) =>
            open ? (
              <animated.div
                className="cal-scroll"
                style={{
                  marginTop: 8,
                  pointerEvents: drawerOpen ? "auto" : "none",
                  width: responsivePanelWidth,
                  maxHeight: drawerMaxHeight,
                  borderRadius: 24,
                  transformOrigin: anchorOrigin,
                  opacity: anim.opacity,
                  transform: anim.y.to(
                    (y) => `translate3d(0, ${y}px, 0) scale(${anim.scale.get()})`,
                  ),
                }}
              >
                <CalovanAppShell
                  snapshot={snapshot}
                  currentMarketSymbol={marketSymbol}
                  surface="overlay"
                  defaultTab="perps"
                  onSendMessage={sendMessage}
                  onOpenSidePanel={() => void sendMessage({ type: "OPEN_SIDE_PANEL" })}
                />
              </animated.div>
            ) : null,
          )}
        </div>
      </animated.div>

      {/* Always-On-Top Document Picture-in-Picture Portal */}
      {pip.isOpen &&
        pip.pipContainer &&
        createPortal(
          <PhoenixPipTerminal
            snapshot={snapshot}
            initialMarketSymbol={room?.marketSymbol || marketSymbol}
            defaultTab={room ? "room" : "perps"}
            onSendMessage={sendMessage}
            onFocusPhoenixTab={(sym) => {
              void sendMessage({ type: "FOCUS_PHOENIX_TAB", symbol: sym });
            }}
            onClose={pip.closePip}
          />,
          pip.pipContainer,
        )}
    </>
  );
};
