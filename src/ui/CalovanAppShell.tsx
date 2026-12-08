import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  Minimize2,
  PanelRightOpen,
  PictureInPicture2,
  Pin,
  Radio,
  Settings,
  Wallet,
  X,
  Zap,
} from "lucide-react";
import {
  JUPITER_MIN_STAKE_USD,
  resolveJupiterExecutionRoute,
  resolvePhoenixExecutionRoute,
} from "../background/hybridExecutionPolicy";
import { CALOVAN_ROOM_BASE_URL } from "../shared/endpoints";
import type { BackgroundResponse, UiToBackgroundMessage } from "../shared/extensionMessages";
import { resolveHeaderWalletUsdBalance } from "../shared/intentTradeMath";
import { formatRoomInviteUrl } from "../shared/roomInvite";
import { normalizeBaseSymbol } from "../shared/roomReducer";
import type { ChartTimeframe, ExtensionStateSnapshot } from "../shared/roomTypes";
import { fetchJupiter5mRounds, type Jupiter5mRound } from "../venues/jupiter/jupiterPredictionApi";
import {
  PhoenixMarketStreamClient,
  type PhoenixStreamSnapshot,
} from "../venues/phoenix/phoenixMarketStream";
import { IntentTradePanel, type IntentMirrorSeed } from "./IntentTradePanel";
import { MarketSparklineCard } from "./MarketSparklineCard";
import { PerpsChartCard, PerpsOrderBookCard } from "./PerpsWideModules";
import { PipMiniStrip } from "./PipMiniStrip";
import { PredictPanel, type PredictViewMode } from "./PredictPanel";
import { RoomPanel, type RoomMirrorRequest } from "./RoomPanel";
import { SettingsSheet } from "./SettingsSheet";
import { GlassSegmented, GlassSurface } from "./liquidGlass/components";
import {
  animated,
  MotionSurfaceProvider,
  SPRING_SHEET,
  SPRING_SNAPPY,
  to,
  useSpring,
} from "./motion";

const FALLBACK_MARKETS = ["SOL", "BTC", "ETH", "HYPE", "DOGE", "AVAX", "BNB", "MSTR", "LTC"];

export type CalovanMainTab = "perps" | "predict" | "room";

export interface CalovanAppShellProps {
  snapshot: ExtensionStateSnapshot;
  currentMarketSymbol: string;
  surface: "popup" | "sidepanel" | "pip" | "overlay";
  defaultTab?: CalovanMainTab;
  defaultPredictCategory?: PredictViewMode;
  initialPipMode?: "mini" | "full";
  onRequestPipModeResize?: (mode: "mini" | "full") => void;
  onSendMessage: (
    msg: UiToBackgroundMessage,
  ) => Promise<BackgroundResponse | undefined> | Promise<unknown> | void;
  onPopOutPip?: () => void;
  onPinRoomFollow?: () => void;
  pipOpen?: boolean;
  onPinOnTop?: () => void;
  onOpenSidePanel?: () => void;
  onFocusPhoenixTab?: (symbol: string) => void;
  onClose?: () => void;
}

/**
 * Calovan Mobile 1:1 Unified Dark Liquid Glass Shell (`Perps` | `Predict` | `Room` | `⚙`).
 * Shared across Popup, Side Panel, PiP (Full + Compact Mini-Strip), and Phoenix overlay.
 */
export const CalovanAppShell: React.FC<CalovanAppShellProps> = ({
  snapshot,
  currentMarketSymbol,
  surface,
  defaultTab = "perps",
  defaultPredictCategory,
  initialPipMode = "full",
  onRequestPipModeResize,
  onSendMessage,
  onPopOutPip,
  onPinRoomFollow,
  pipOpen = false,
  onPinOnTop,
  onOpenSidePanel,
  onFocusPhoenixTab,
  onClose,
}) => {
  const { room, pipWallet, preferences } = snapshot;
  const hideActiveRoomTab = surface === "overlay" && Boolean(room);
  const [activeTab, setActiveTab] = useState<CalovanMainTab>(() =>
    hideActiveRoomTab && defaultTab === "room" ? "perps" : defaultTab,
  );
  const [pipMode, setPipMode] = useState<"mini" | "full">(initialPipMode);
  const [settingsOpen, setSettingsOpen] = useState(false);

  useEffect(() => {
    if (hideActiveRoomTab && activeTab === "room") {
      setActiveTab("perps");
    }
  }, [hideActiveRoomTab, activeTab]);

  const shellRef = useRef<HTMLDivElement | null>(null);
  const [shellWidth, setShellWidth] = useState<number>(() => {
    if (surface === "overlay" || surface === "popup") return 404;
    if (typeof window !== "undefined" && window.innerWidth > 0) return window.innerWidth;
    return 404;
  });

  useEffect(() => {
    if (surface === "overlay" || surface === "popup") {
      setShellWidth(404);
      return;
    }
    const el = shellRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const measure = () => {
      const w = Math.round(el.getBoundingClientRect().width);
      if (w > 0) setShellWidth(w);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [surface]);

  const isWide = !(surface === "overlay" || surface === "popup") && shellWidth >= 520;
  const isSingleRowHeader = !(surface === "overlay" || surface === "popup") && shellWidth >= 540;
  const isPredictSplitWide = !(surface === "overlay" || surface === "popup") && shellWidth >= 560;
  const isDesktopWide = !(surface === "overlay" || surface === "popup") && shellWidth >= 740;

  const [mirrorSeed, setMirrorSeed] = useState<IntentMirrorSeed | null>(null);
  const seedCounterRef = useRef(0);

  // Live Jupiter 5m rounds for the dedicated Predict tab only
  const [jupiterRounds, setJupiterRounds] = useState<Jupiter5mRound[]>([]);
  const [loadingRounds, setLoadingRounds] = useState(defaultTab === "predict");
  const [roundsError, setRoundsError] = useState<string | null>(null);

  useEffect(() => {
    setPipMode(initialPipMode);
  }, [initialPipMode]);

  const [symbol, setSymbol] = useState(
    () => normalizeBaseSymbol(room?.marketSymbol || currentMarketSymbol) || "SOL",
  );
  const [chartTimeframe, setChartTimeframe] = useState<ChartTimeframe>(
    () => room?.viewport.timeframe ?? "FIVE_MINUTES",
  );

  useEffect(() => {
    const next = normalizeBaseSymbol(room?.marketSymbol || currentMarketSymbol);
    if (next) setSymbol(next);
  }, [room?.marketSymbol, currentMarketSymbol]);

  useEffect(() => {
    if (room?.viewport.timeframe) {
      setChartTimeframe(room.viewport.timeframe);
    }
  }, [room?.viewport.timeframe]);

  const [stream, setStream] = useState<PhoenixStreamSnapshot>({
    symbol,
    timeframe: chartTimeframe,
    connected: false,
    loadingCandles: true,
    markets: [],
    stats: null,
    book: null,
    candles: [],
    error: null,
  });

  const clientRef = useRef<PhoenixMarketStreamClient | null>(null);

  useEffect(() => {
    const client = new PhoenixMarketStreamClient(symbol, chartTimeframe, (next) => {
      setStream(next);
    });
    clientRef.current = client;
    client.start();
    return () => {
      client.destroy();
      clientRef.current = null;
    };
  }, []);

  useEffect(() => {
    clientRef.current?.setMarket(symbol, chartTimeframe);
  }, [symbol, chartTimeframe]);

  const loadJupiterRounds = useCallback(async () => {
    setLoadingRounds(true);
    try {
      const res = (await onSendMessage({
        type: "JUPITER_FETCH_5M_ROUNDS",
      })) as BackgroundResponse | undefined;
      if (res?.ok && res.jupiterRounds) {
        setJupiterRounds(res.jupiterRounds);
        setRoundsError(null);
      } else if (!res) {
        // Direct fallback when rendered outside extension background (e.g. preview)
        const direct = await fetchJupiter5mRounds();
        setJupiterRounds(direct);
        setRoundsError(null);
      } else if (!res.ok) {
        setRoundsError(res.error);
      }
    } catch (err) {
      setRoundsError(err instanceof Error ? err.message : "Could not load 5m rounds.");
    } finally {
      setLoadingRounds(false);
    }
  }, [onSendMessage]);

  const shouldPollRounds = activeTab === "predict";

  useEffect(() => {
    if (!shouldPollRounds) return;
    void loadJupiterRounds();
    const timer = window.setInterval(() => void loadJupiterRounds(), 6_000);
    return () => window.clearInterval(timer);
  }, [shouldPollRounds, loadJupiterRounds]);

  const markPrice =
    stream.stats?.markPrice ||
    stream.book?.midPrice ||
    stream.candles[stream.candles.length - 1]?.close ||
    snapshot.markPrices[symbol.toUpperCase()] ||
    0;

  const change24h = useMemo(() => {
    if (stream.stats?.change24hPercent !== null && stream.stats?.change24hPercent !== undefined) {
      return stream.stats.change24hPercent;
    }
    if (stream.candles.length >= 2) {
      const first = stream.candles[0].open;
      const last = stream.candles[stream.candles.length - 1].close;
      if (first > 0) return ((last - first) / first) * 100;
    }
    return null;
  }, [stream.stats, stream.candles]);

  const marketOptions = useMemo(() => {
    const set = new Set<string>(FALLBACK_MARKETS);
    for (const m of stream.markets) set.add(m.symbol);
    set.add(symbol);
    return Array.from(set);
  }, [stream.markets, symbol]);

  const phoenixRoute = useMemo(
    () => resolvePhoenixExecutionRoute(pipWallet, preferences.walletAddress),
    [pipWallet, preferences.walletAddress],
  );
  const jupiterRoute = useMemo(
    () => resolveJupiterExecutionRoute(pipWallet, JUPITER_MIN_STAKE_USD),
    [pipWallet],
  );
  const phoenixOneClick = phoenixRoute.route === "option2_local";
  const jupiterOneClick = jupiterRoute.route === "option2_local";
  const visibleTab: CalovanMainTab =
    hideActiveRoomTab && activeTab === "room" ? "perps" : activeTab;
  const oneClickReady =
    visibleTab === "predict"
      ? jupiterOneClick
      : visibleTab === "perps"
        ? phoenixOneClick
        : phoenixOneClick || jupiterOneClick;
  const roomCount = room ? Math.max(1, room.participants.length) : 0;

  const handleMirrorIntent = (req: RoomMirrorRequest) => {
    const nextSym = normalizeBaseSymbol(req.symbol) || symbol;
    setSymbol(nextSym);
    setMirrorSeed({
      id: ++seedCounterRef.current,
      symbol: nextSym,
      isLong: req.isLong,
      leverage: req.leverage,
      venue: "phoenix",
    });
    setSettingsOpen(false);
    setActiveTab("perps");
    if (surface === "pip" && pipMode === "mini") {
      onRequestPipModeResize?.("full");
      setPipMode("full");
    }
  };

  const handleOpenPhoenixPro = (sym: string) => {
    if (onFocusPhoenixTab) {
      onFocusPhoenixTab(sym);
      return;
    }
    void onSendMessage({ type: "OPEN_PHOENIX_MARKET", symbol: sym });
  };

  const [startingLive, setStartingLive] = useState(false);
  const [copiedHeaderInvite, setCopiedHeaderInvite] = useState(false);
  const copiedHeaderTimerRef = useRef<number | null>(null);

  useEffect(() => {
    setStartingLive(false);
    setCopiedHeaderInvite(false);
  }, [room?.roomId]);

  useEffect(() => {
    return () => {
      if (copiedHeaderTimerRef.current !== null) {
        window.clearTimeout(copiedHeaderTimerRef.current);
      }
    };
  }, []);

  const handleGoLive = useCallback(async () => {
    if (room || snapshot.busy || startingLive) return;
    setStartingLive(true);
    try {
      await onSendMessage({
        type: "START_ROOM",
        marketId: symbol,
        marketSymbol: symbol,
        venueId: "phoenix",
        timeframe: chartTimeframe,
      });
      setSettingsOpen(false);
      setActiveTab("room");
    } finally {
      setStartingLive(false);
    }
  }, [room, snapshot.busy, startingLive, onSendMessage, symbol, chartTimeframe]);

  const handleCopyHeaderInvite = useCallback(async () => {
    if (!room) return;
    const inviteUrl = formatRoomInviteUrl(room.roomId, CALOVAN_ROOM_BASE_URL, "phoenix");
    try {
      await navigator.clipboard.writeText(inviteUrl);
      setCopiedHeaderInvite(true);
      if (copiedHeaderTimerRef.current !== null) {
        window.clearTimeout(copiedHeaderTimerRef.current);
      }
      copiedHeaderTimerRef.current = window.setTimeout(() => {
        setCopiedHeaderInvite(false);
        copiedHeaderTimerRef.current = null;
      }, 1_600);
    } catch {}
  }, [room]);

  const visibleTabForMotion: CalovanMainTab =
    hideActiveRoomTab && activeTab === "room" ? "perps" : activeTab;
  const viewKey = settingsOpen ? "settings" : visibleTabForMotion;
  const viewMountedRef = useRef(false);
  const [viewSpring] = useSpring(() => {
    const animate = viewMountedRef.current;
    viewMountedRef.current = true;
    return {
      from: !animate
        ? { opacity: 1, x: 0, y: 0 }
        : settingsOpen
          ? { opacity: 0.4, x: 14, y: 0 }
          : { opacity: 0.72, x: 0, y: 5 },
      to: { opacity: 1, x: 0, y: 0 },
      reset: animate,
      config: settingsOpen ? SPRING_SHEET : SPRING_SNAPPY,
      immediate: surface === "pip",
    };
  }, [viewKey]);

  // Compact Mini-Strip Mode for Live Room Auto-Follow PiP
  if (surface === "pip" && pipMode === "mini") {
    return (
      <MotionSurfaceProvider immediate>
        <PipMiniStrip
          snapshot={snapshot}
          symbol={symbol}
          markPrice={markPrice}
          change24h={change24h}
          connected={stream.connected}
          onSendMessage={onSendMessage}
          onExpandToTrade={() => {
            onRequestPipModeResize?.("full");
            setPipMode("full");
            setSettingsOpen(false);
            setActiveTab("perps");
          }}
          onExpandAndMirror={handleMirrorIntent}
          onFocusPhoenixTab={handleOpenPhoenixPro}
          onPinOnTop={onPinOnTop}
          onClose={onClose}
        />
      </MotionSurfaceProvider>
    );
  }

  const isFloatingSurface = surface === "overlay";
  const isFlatSurface = !isFloatingSurface;

  const tabOptions = [
    { value: "perps" as const, label: "Perps", accent: "lime" as const },
    { value: "predict" as const, label: "Predict", accent: "cyan" as const },
    ...(!hideActiveRoomTab
      ? [
          {
            value: "room" as const,
            label: (
              <>
                {room && (
                  <span
                    className={room.connected ? "cal-dot-live" : "cal-dot-offline"}
                    style={{ width: 5, height: 5 }}
                  />
                )}
                <span>{room ? `Room·${roomCount}` : "Room"}</span>
              </>
            ),
            accent: "neutral" as const,
          },
        ]
      : []),
  ];

  const headerUsdBalance = useMemo(
    () =>
      resolveHeaderWalletUsdBalance({
        walletAddress: preferences.walletAddress,
        phoenixOwnerWallet: pipWallet.phoenixOwnerWallet,
        mainWalletUsdcBalance: pipWallet.mainWalletUsdcBalance,
        pipWalletConfigured: pipWallet.configured,
        pipWalletPublicKey: pipWallet.publicKey,
        pipWalletUsdcBalance: pipWallet.usdcBalance,
      }),
    [
      preferences.walletAddress,
      pipWallet.phoenixOwnerWallet,
      pipWallet.mainWalletUsdcBalance,
      pipWallet.configured,
      pipWallet.publicKey,
      pipWallet.usdcBalance,
    ],
  );

  const walletPillLabel =
    headerUsdBalance !== null
      ? headerUsdBalance >= 10_000
        ? `$${(headerUsdBalance / 1000).toFixed(1)}K`
        : `$${headerUsdBalance.toLocaleString("en-US", {
            minimumFractionDigits: 2,
            maximumFractionDigits: 2,
          })}`
      : oneClickReady
        ? "1-Click"
        : "Wallet";

  const showWalletPill = isFlatSurface || headerUsdBalance !== null || oneClickReady;

  const utilityControls = (
    <div style={{ display: "flex", alignItems: "center", gap: 4, flexShrink: 0 }}>
      {/* Compact 1-Click / Wallet Balance Pill (hidden as a bare duplicate on disconnected overlay) */}
      {showWalletPill && (
        <button
          type="button"
          className={`cal-lg-chip cal-tabular ${oneClickReady ? "cal-lg-chip--lime" : ""}`}
          style={{
            height: 28,
            padding: "0 8px",
            fontSize: 10.5,
            gap: 4,
          }}
          title={
            oneClickReady
              ? `1-Click trading active (${walletPillLabel}) — click to manage wallet`
              : headerUsdBalance !== null
                ? `Wallet balance ${walletPillLabel} USDC — click to manage wallet & 1-Click`
                : "Connect wallet or enable 1-Click trading"
          }
          onClick={() => setSettingsOpen((v) => !v)}
        >
          {oneClickReady ? <Zap size={11} /> : <Wallet size={11} />}
          <span>{walletPillLabel}</span>
        </button>
      )}

      {surface === "pip" && (
        <button
          type="button"
          className="cal-lg-icon-btn"
          title="Collapse to compact mini-strip"
          onClick={() => {
            onRequestPipModeResize?.("mini");
            setPipMode("mini");
          }}
        >
          <Minimize2 size={12} />
        </button>
      )}

      {onPinOnTop && (
        <button
          type="button"
          className="cal-lg-icon-btn"
          title="Pin Always-On-Top PiP"
          style={{ color: "#64D9E7" }}
          onClick={onPinOnTop}
        >
          <Pin size={13} />
        </button>
      )}

      {onPopOutPip && (
        <button
          type="button"
          className={`cal-lg-icon-btn ${pipOpen ? "cal-lg-icon-btn--active" : ""}`}
          title={pipOpen ? "Close PiP window" : "Pop out PiP window"}
          style={{ color: "#64D9E7" }}
          onClick={onPopOutPip}
        >
          <PictureInPicture2 size={13} />
        </button>
      )}

      {onOpenSidePanel && (
        <button
          type="button"
          className="cal-lg-icon-btn"
          title="Open Chrome Side Panel"
          onClick={onOpenSidePanel}
        >
          <PanelRightOpen size={13} />
        </button>
      )}

      <button
        type="button"
        className={`cal-lg-icon-btn ${settingsOpen ? "cal-lg-icon-btn--active" : ""}`}
        title="Settings"
        onClick={() => setSettingsOpen((v) => !v)}
      >
        <Settings size={13} />
      </button>

      {onClose && (
        <button type="button" className="cal-lg-icon-btn" title="Close" onClick={onClose}>
          <X size={13} />
        </button>
      )}
    </div>
  );

  const headerLiveAction = room ? (
    <button
      type="button"
      className="cal-lg-chip cal-lg-chip--lime cal-tabular"
      title={
        copiedHeaderInvite
          ? "Invite link copied"
          : `Live ${room.marketSymbol} room (${room.roomId}) — click to copy invite link`
      }
      onClick={() => void handleCopyHeaderInvite()}
      style={{
        height: 28,
        padding: "0 10px 0 8px",
        fontSize: 11.5,
        gap: 6,
        flexShrink: 0,
      }}
    >
      <span
        className={room.connected ? "cal-dot-live" : "cal-dot-offline"}
        style={{ width: 6, height: 6 }}
      />
      <span>{copiedHeaderInvite ? "Copied" : `${room.marketSymbol} · ${room.roomId}`}</span>
      {copiedHeaderInvite && <Check size={11} />}
    </button>
  ) : (
    <button
      type="button"
      className="cal-pill-btn cal-btn-primary"
      disabled={snapshot.busy || startingLive}
      title={`Go live on ${symbol}`}
      onClick={() => void handleGoLive()}
      style={{
        height: 28,
        padding: "0 11px 0 9px",
        fontSize: 12,
        gap: 5,
        flexShrink: 0,
      }}
    >
      <Radio size={13} />
      <span>{snapshot.busy || startingLive ? "Starting…" : "Go live"}</span>
    </button>
  );

  const body = (
    <MotionSurfaceProvider immediate={surface === "pip"}>
      <div
        className="cal-shell-inner"
        style={{ display: "flex", flexDirection: "column", gap: isFlatSurface ? 12 : 13 }}
      >
        {/* Top Header Bar:
          - Wide Side Panel / Resized PiP (>= 500px): Single balanced row (Go live | compact tabs | utility controls)
          - Compact Popup / Narrow Side Panel / PiP (< 500px): Go live + utility controls over full-width flat tabs
          - phoenix.trade Floating Overlay: Compact Liquid Glass header */}
        {isFlatSurface ? (
          isSingleRowHeader ? (
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "auto minmax(196px, 276px) auto",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 12,
              }}
            >
              {headerLiveAction}

              <GlassSegmented
                ariaLabel="Calovan view"
                variant="flat"
                fullWidth
                value={activeTab}
                onChange={(next) => {
                  setSettingsOpen(false);
                  if (next === "predict" && jupiterRounds.length === 0) {
                    setLoadingRounds(true);
                  }
                  setActiveTab(next);
                }}
                options={tabOptions}
              />

              {utilityControls}
            </div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                }}
              >
                {headerLiveAction}
                {utilityControls}
              </div>

              <GlassSegmented
                ariaLabel="Calovan view"
                variant="flat"
                fullWidth
                value={activeTab}
                onChange={(next) => {
                  setSettingsOpen(false);
                  if (next === "predict" && jupiterRounds.length === 0) {
                    setLoadingRounds(true);
                  }
                  setActiveTab(next);
                }}
                options={tabOptions}
              />
            </div>
          )
        ) : (
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 6,
            }}
          >
            <GlassSegmented
              ariaLabel="Calovan view"
              value={visibleTab}
              onChange={(next) => {
                setSettingsOpen(false);
                if (next === "predict" && jupiterRounds.length === 0) {
                  setLoadingRounds(true);
                }
                setActiveTab(next);
              }}
              options={tabOptions}
            />
            {utilityControls}
          </div>
        )}

        {/* Main Content Body (subtle directional spring on view / Settings transitions) */}
        <animated.div
          style={{
            opacity: viewSpring.opacity,
            transform: to([viewSpring.x, viewSpring.y], (x, y) => `translate3d(${x}px, ${y}px, 0)`),
          }}
        >
          {settingsOpen ? (
            <SettingsSheet
              snapshot={snapshot}
              surface={surface}
              onSendMessage={onSendMessage}
              onClose={() => setSettingsOpen(false)}
            />
          ) : visibleTab === "perps" ? (
            isDesktopWide ? (
              /* Desktop-Wide (>= 740px): Full-Width Market Telemetry Header + 2-Column Pro Desk (Chart + Book | Intent Ticket) */
              <div style={{ display: "flex", flexDirection: "column", gap: 11 }}>
                <MarketSparklineCard
                  symbol={symbol}
                  markPrice={markPrice}
                  change24h={change24h}
                  candles={stream.candles}
                  connected={stream.connected}
                  loading={stream.loadingCandles}
                  stats={stream.stats}
                  book={stream.book}
                  markets={stream.markets}
                  marketOptions={marketOptions}
                  onSelectSymbol={(nextSym) => {
                    const clean = normalizeBaseSymbol(nextSym);
                    if (clean) setSymbol(clean);
                  }}
                  wide
                />
                <div
                  style={{
                    display: "grid",
                    gridTemplateColumns: "minmax(0, 1.45fr) minmax(320px, 376px)",
                    gap: 12,
                    alignItems: "start",
                  }}
                >
                  <div style={{ display: "flex", flexDirection: "column", gap: 11, minWidth: 0 }}>
                    <PerpsChartCard
                      symbol={symbol}
                      marketOptions={marketOptions}
                      candles={stream.candles}
                      loadingCandles={stream.loadingCandles}
                      markPrice={markPrice}
                      timeframe={chartTimeframe}
                      height={244}
                      onSelectSymbol={(nextSym) => {
                        const clean = normalizeBaseSymbol(nextSym);
                        if (clean) setSymbol(clean);
                      }}
                      onChangeTimeframe={setChartTimeframe}
                    />
                    <PerpsOrderBookCard
                      symbol={symbol}
                      book={stream.book}
                      markPrice={markPrice}
                      connected={stream.connected}
                      layout="split"
                    />
                  </div>

                  <div style={{ position: "sticky", top: 0, minWidth: 0 }}>
                    <IntentTradePanel
                      symbol={symbol}
                      markPrice={markPrice}
                      markets={stream.markets}
                      marketOptions={marketOptions}
                      walletAddress={preferences.walletAddress}
                      pipWallet={pipWallet}
                      mirrorSeed={mirrorSeed}
                      onSelectSymbol={(nextSym) => {
                        const clean = normalizeBaseSymbol(nextSym);
                        if (clean) setSymbol(clean);
                      }}
                      onOpenPhoenixPro={handleOpenPhoenixPro}
                      onSendMessage={onSendMessage}
                    />
                  </div>
                </div>
              </div>
            ) : isWide ? (
              /* Medium-Wide (500px–739px Side Panel / Resized PiP): Telemetry + Live OHLC Chart + 2-Col (Intent | Order Book) */
              <div style={{ display: "flex", flexDirection: "column", gap: 11 }}>
                <MarketSparklineCard
                  symbol={symbol}
                  markPrice={markPrice}
                  change24h={change24h}
                  candles={stream.candles}
                  connected={stream.connected}
                  loading={stream.loadingCandles}
                  stats={stream.stats}
                  book={stream.book}
                  markets={stream.markets}
                  marketOptions={marketOptions}
                  onSelectSymbol={(nextSym) => {
                    const clean = normalizeBaseSymbol(nextSym);
                    if (clean) setSymbol(clean);
                  }}
                  wide
                />
                <PerpsChartCard
                  symbol={symbol}
                  marketOptions={marketOptions}
                  candles={stream.candles}
                  loadingCandles={stream.loadingCandles}
                  markPrice={markPrice}
                  timeframe={chartTimeframe}
                  height={190}
                  onSelectSymbol={(nextSym) => {
                    const clean = normalizeBaseSymbol(nextSym);
                    if (clean) setSymbol(clean);
                  }}
                  onChangeTimeframe={setChartTimeframe}
                />
                <div
                  style={{
                    display: "grid",
                    gridTemplateColumns: "minmax(300px, 1.4fr) minmax(170px, 0.8fr)",
                    gap: 10,
                    alignItems: "start",
                  }}
                >
                  <div style={{ minWidth: 0 }}>
                    <IntentTradePanel
                      symbol={symbol}
                      markPrice={markPrice}
                      markets={stream.markets}
                      marketOptions={marketOptions}
                      walletAddress={preferences.walletAddress}
                      pipWallet={pipWallet}
                      mirrorSeed={mirrorSeed}
                      onSelectSymbol={(nextSym) => {
                        const clean = normalizeBaseSymbol(nextSym);
                        if (clean) setSymbol(clean);
                      }}
                      onOpenPhoenixPro={handleOpenPhoenixPro}
                      onSendMessage={onSendMessage}
                    />
                  </div>
                  <div style={{ minWidth: 0 }}>
                    <PerpsOrderBookCard
                      symbol={symbol}
                      book={stream.book}
                      markPrice={markPrice}
                      connected={stream.connected}
                      layout="vertical"
                    />
                  </div>
                </div>
              </div>
            ) : isFloatingSurface ? (
              /* On-site Overlay Drawer: strictly compact intent-based Perps composer (native Phoenix chart is already behind it) */
              <IntentTradePanel
                symbol={symbol}
                markPrice={markPrice}
                markets={stream.markets}
                marketOptions={marketOptions}
                walletAddress={preferences.walletAddress}
                pipWallet={pipWallet}
                mirrorSeed={mirrorSeed}
                onSelectSymbol={(nextSym) => {
                  const clean = normalizeBaseSymbol(nextSym);
                  if (clean) setSymbol(clean);
                }}
                onSendMessage={onSendMessage}
              />
            ) : (
              /* Compact (< 500px): Calovan Mobile 1:1 stack */
              <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                <MarketSparklineCard
                  symbol={symbol}
                  markPrice={markPrice}
                  change24h={change24h}
                  candles={stream.candles}
                  connected={stream.connected}
                  loading={stream.loadingCandles}
                  markets={stream.markets}
                  marketOptions={marketOptions}
                  onSelectSymbol={(nextSym) => {
                    const clean = normalizeBaseSymbol(nextSym);
                    if (clean) setSymbol(clean);
                  }}
                />
                <IntentTradePanel
                  symbol={symbol}
                  markPrice={markPrice}
                  markets={stream.markets}
                  marketOptions={marketOptions}
                  walletAddress={preferences.walletAddress}
                  pipWallet={pipWallet}
                  mirrorSeed={mirrorSeed}
                  onSelectSymbol={(nextSym) => {
                    const clean = normalizeBaseSymbol(nextSym);
                    if (clean) setSymbol(clean);
                  }}
                  onOpenPhoenixPro={handleOpenPhoenixPro}
                  onSendMessage={onSendMessage}
                />
              </div>
            )
          ) : visibleTab === "predict" ? (
            <PredictPanel
              symbol={symbol}
              rounds={jupiterRounds}
              loadingRounds={loadingRounds}
              roundsError={roundsError}
              walletAddress={preferences.walletAddress}
              pipWallet={pipWallet}
              surface={surface}
              wide={isPredictSplitWide}
              defaultCategory={defaultPredictCategory}
              onSelectSymbol={(nextSym) => {
                const clean = normalizeBaseSymbol(nextSym);
                if (clean) setSymbol(clean);
              }}
              onRefreshRounds={() => void loadJupiterRounds()}
              onSendMessage={onSendMessage}
            />
          ) : (
            <RoomPanel
              snapshot={snapshot}
              currentMarketSymbol={symbol}
              marketOptions={marketOptions}
              onSelectMarket={(nextSym) => {
                const clean = normalizeBaseSymbol(nextSym);
                if (clean) setSymbol(clean);
              }}
              wide={isWide}
              desktopWide={isDesktopWide}
              candles={stream.candles}
              loadingCandles={stream.loadingCandles}
              markPrice={markPrice}
              change24h={change24h}
              chartTimeframe={chartTimeframe}
              onChangeTimeframe={setChartTimeframe}
              onSendMessage={async (m) => {
                await onSendMessage(m);
              }}
              onMirrorIntent={handleMirrorIntent}
              onPinRoomFollow={onPinRoomFollow}
              pipOpen={pipOpen}
            />
          )}
        </animated.div>
      </div>
    </MotionSurfaceProvider>
  );

  const surfaceTone = visibleTab === "predict" || visibleTab === "room" ? "cyan" : "obsidian";

  if (isFloatingSurface) {
    return (
      <GlassSurface
        radius={24}
        refraction={20}
        bezel={0.28}
        blur={8}
        specular={0.5}
        tone={surfaceTone}
        style={{ padding: 15 }}
      >
        {body}
      </GlassSurface>
    );
  }

  return (
    <div
      ref={shellRef}
      className="cal-flat-stage cal-shell-container cal-scroll"
      data-calovan-theme="flat"
      style={{
        height: surface === "pip" ? "100%" : undefined,
        minHeight: surface === "sidepanel" ? "100vh" : surface === "pip" ? "100%" : undefined,
        padding: isWide ? "14px 16px 16px" : "12px 14px 14px",
        display: "flex",
        flexDirection: "column",
      }}
    >
      {body}
    </div>
  );
};
