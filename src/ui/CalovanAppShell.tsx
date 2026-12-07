import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Minimize2,
  PanelRightOpen,
  PictureInPicture2,
  Pin,
  Settings,
  Wallet,
  X,
  Zap,
} from "lucide-react";
import { resolvePhoenixExecutionRoute } from "../background/hybridExecutionPolicy";
import type { TvQuickToolAction } from "../content/tradingViewBridge";
import type {
  BackgroundResponse,
  OrderPrefillRequest,
  UiToBackgroundMessage,
} from "../shared/extensionMessages";
import { normalizeBaseSymbol } from "../shared/roomReducer";
import type { ChartTimeframe, ExtensionStateSnapshot } from "../shared/roomTypes";
import {
  fetchJupiter5mRounds,
  type Jupiter5mRound,
} from "../venues/jupiter/jupiterPredictionApi";
import {
  PhoenixMarketStreamClient,
  type PhoenixStreamSnapshot,
} from "../venues/phoenix/phoenixMarketStream";
import { IntentTradePanel, type IntentMirrorSeed } from "./IntentTradePanel";
import { CalovanLogo } from "./CalovanLogo";
import { MarketSparklineCard } from "./MarketSparklineCard";
import { PipMiniStrip } from "./PipMiniStrip";
import { PredictPanel, type PredictSeed, type PredictViewMode } from "./PredictPanel";
import { RoomPanel, type RoomMirrorRequest, type RoomPredictRequest } from "./RoomPanel";
import { SettingsSheet } from "./SettingsSheet";
import { GlassSegmented, GlassSurface } from "./liquidGlass/components";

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
  onApplySetup?: (prefill: OrderPrefillRequest) => void;
  onDetectWallet?: () => Promise<string | null>;
  tvConnected?: boolean;
  laserEnabled?: boolean;
  onToggleLaser?: () => void;
  onQuickTool?: (action: TvQuickToolAction) => void;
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
  onApplySetup,
  onDetectWallet,
  tvConnected = false,
  laserEnabled = false,
  onToggleLaser,
  onQuickTool,
  onClose,
}) => {
  const { room, pipWallet, preferences } = snapshot;
  const [activeTab, setActiveTab] = useState<CalovanMainTab>(defaultTab);
  const [pipMode, setPipMode] = useState<"mini" | "full">(initialPipMode);
  const [settingsOpen, setSettingsOpen] = useState(false);

  const [mirrorSeed, setMirrorSeed] = useState<IntentMirrorSeed | null>(null);
  const [predictSeed, setPredictSeed] = useState<PredictSeed | null>(null);
  const seedCounterRef = useRef(0);

  // Live Jupiter 5m rounds shared cleanly by both Predict tab and Room Social 5m strip
  const [jupiterRounds, setJupiterRounds] = useState<Jupiter5mRound[]>([]);
  const [loadingRounds, setLoadingRounds] = useState(false);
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
        const direct = await fetchJupiter5mRounds(preferences.jupiterApiKey);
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
  }, [onSendMessage, preferences.jupiterApiKey]);

  const shouldPollRounds =
    activeTab === "predict" || (activeTab === "room" && Boolean(room));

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
  const oneClickReady = phoenixRoute.route === "option2_local";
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

  const handleOpenPredict = (req: RoomPredictRequest) => {
    const nextSym = normalizeBaseSymbol(req.symbol) || symbol;
    setSymbol(nextSym);
    setPredictSeed({
      id: ++seedCounterRef.current,
      symbol: nextSym,
      isUp: req.isUp,
    });
    setSettingsOpen(false);
    setActiveTab("predict");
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

  // Compact Mini-Strip Mode for Live Room Auto-Follow PiP
  if (surface === "pip" && pipMode === "mini") {
    return (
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
        onExpandAndPredict={handleOpenPredict}
        onFocusPhoenixTab={handleOpenPhoenixPro}
        onPinOnTop={onPinOnTop}
        onClose={onClose}
      />
    );
  }

  const isFloatingSurface = surface === "overlay";
  const isFlatSurface = !isFloatingSurface;
  const compactStatusPill = !isFlatSurface && Boolean(onOpenSidePanel && onPopOutPip);

  const tabOptions = [
    { value: "perps" as const, label: "Perps", accent: "lime" as const },
    { value: "predict" as const, label: "Predict", accent: "cyan" as const },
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
  ];

  const utilityControls = (
    <div style={{ display: "flex", alignItems: "center", gap: 4, flexShrink: 0 }}>
      {/* Compact 1-Click / Wallet Status Pill */}
      <button
        type="button"
        className={`cal-lg-chip ${oneClickReady ? "cal-lg-chip--lime" : ""}`}
        style={{
          height: 28,
          padding: compactStatusPill ? "0 7px" : "0 8px",
          fontSize: 10.5,
          gap: 4,
        }}
        title={
          oneClickReady
            ? "1-Click trading active — click to manage key"
            : "Trades confirm in your browser wallet — click to enable 1-Click"
        }
        onClick={() => setSettingsOpen((v) => !v)}
      >
        {oneClickReady ? <Zap size={11} /> : <Wallet size={11} />}
        {!compactStatusPill && <span>{oneClickReady ? "1-Click" : "Wallet"}</span>}
      </button>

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
        <button
          type="button"
          className="cal-lg-icon-btn"
          title="Close"
          onClick={onClose}
        >
          <X size={13} />
        </button>
      )}
    </div>
  );

  const body = (
    <div style={{ display: "flex", flexDirection: "column", gap: isFlatSurface ? 12 : 13 }}>
      {/* Top Header Bar: Calovan Flat Brand + Full-Width Segmented Tabs for Popup/SidePanel/PiP; Compact Glass Row on phoenix.trade overlay */}
      {isFlatSurface ? (
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
            }}
          >
            <div style={{ display: "inline-flex", alignItems: "center", gap: 7, minWidth: 0 }}>
              <CalovanLogo size={18} framed={false} />
              <span
                style={{
                  fontSize: 15,
                  fontWeight: 700,
                  letterSpacing: "-0.02em",
                  color: "#FFFFFF",
                }}
              >
                Calovan
              </span>
            </div>
            {utilityControls}
          </div>

          <GlassSegmented
            ariaLabel="Calovan view"
            variant="flat"
            fullWidth
            value={activeTab}
            onChange={(next) => {
              setSettingsOpen(false);
              setActiveTab(next);
            }}
            options={tabOptions}
          />
        </div>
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
            value={activeTab}
            onChange={(next) => {
              setSettingsOpen(false);
              setActiveTab(next);
            }}
            options={tabOptions}
          />
          {utilityControls}
        </div>
      )}

      {/* Main Content Body */}
      {settingsOpen ? (
        <SettingsSheet
          snapshot={snapshot}
          onSendMessage={onSendMessage}
          onDetectWallet={onDetectWallet}
          onClose={() => setSettingsOpen(false)}
        />
      ) : activeTab === "perps" ? (
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <MarketSparklineCard
            symbol={symbol}
            markPrice={markPrice}
            change24h={change24h}
            candles={stream.candles}
            connected={stream.connected}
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
      ) : activeTab === "predict" ? (
        <PredictPanel
          symbol={symbol}
          rounds={jupiterRounds}
          loadingRounds={loadingRounds}
          roundsError={roundsError}
          walletAddress={preferences.walletAddress}
          jupiterApiKey={preferences.jupiterApiKey}
          pipWallet={pipWallet}
          predictSeed={predictSeed}
          defaultCategory={defaultPredictCategory}
          inRoom={Boolean(room)}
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
          jupiterRounds={jupiterRounds}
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
          onOpenPredict={handleOpenPredict}
          onPinRoomFollow={onPinRoomFollow}
          pipOpen={pipOpen}
          onApplySetup={onApplySetup}
          tvConnected={tvConnected}
          laserEnabled={laserEnabled}
          onToggleLaser={onToggleLaser}
          onQuickTool={onQuickTool}
        />
      )}
    </div>
  );

  const surfaceTone =
    activeTab === "predict" || activeTab === "room" ? "cyan" : "obsidian";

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
      className="cal-flat-stage cal-scroll"
      data-calovan-theme="flat"
      style={{
        height: surface === "pip" ? "100%" : undefined,
        minHeight: surface === "sidepanel" ? "100vh" : surface === "pip" ? "100%" : undefined,
        padding: "12px 14px 14px",
        display: "flex",
        flexDirection: "column",
      }}
    >
      {body}
    </div>
  );
};
