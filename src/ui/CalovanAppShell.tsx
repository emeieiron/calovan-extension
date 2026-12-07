import React, { useEffect, useMemo, useRef, useState } from "react";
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
import type { ExtensionStateSnapshot } from "../shared/roomTypes";
import {
  PhoenixMarketStreamClient,
  type PhoenixStreamSnapshot,
} from "../venues/phoenix/phoenixMarketStream";
import { IntentTradePanel, type IntentMirrorSeed } from "./IntentTradePanel";
import { MarketSparklineCard } from "./MarketSparklineCard";
import { PipMiniStrip } from "./PipMiniStrip";
import { RoomPanel, type RoomMirrorRequest } from "./RoomPanel";
import { SettingsSheet } from "./SettingsSheet";
import { GlassSegmented, GlassSurface } from "./liquidGlass/components";

const FALLBACK_MARKETS = ["SOL", "BTC", "ETH", "HYPE", "DOGE", "AVAX", "BNB", "MSTR", "LTC"];

export interface CalovanAppShellProps {
  snapshot: ExtensionStateSnapshot;
  currentMarketSymbol: string;
  surface: "popup" | "sidepanel" | "pip" | "overlay";
  defaultTab?: "trade" | "room";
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
 * Idea 1 ("Calovan Mobile 1:1") Unified Dark Liquid Glass Shell.
 * Shared across Popup, Side Panel, PiP, and compact Phoenix popover so every
 * extension surface feels like one cohesive execution-first Calovan app.
 */
export const CalovanAppShell: React.FC<CalovanAppShellProps> = ({
  snapshot,
  currentMarketSymbol,
  surface,
  defaultTab = "trade",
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
  const [activeTab, setActiveTab] = useState<"trade" | "room">(defaultTab);
  const [pipMode, setPipMode] = useState<"mini" | "full">(initialPipMode);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [mirrorSeed, setMirrorSeed] = useState<IntentMirrorSeed | null>(null);
  const mirrorCounterRef = useRef(0);

  useEffect(() => {
    setPipMode(initialPipMode);
  }, [initialPipMode]);

  const [symbol, setSymbol] = useState(
    () => normalizeBaseSymbol(room?.marketSymbol || currentMarketSymbol) || "SOL",
  );

  // Sync active symbol when room market or active Phoenix tab changes
  useEffect(() => {
    const next = normalizeBaseSymbol(room?.marketSymbol || currentMarketSymbol);
    if (next) setSymbol(next);
  }, [room?.marketSymbol, currentMarketSymbol]);

  // Live Phoenix market stream for price + sparkline + markets dropdown
  const [stream, setStream] = useState<PhoenixStreamSnapshot>({
    symbol,
    timeframe: "FIVE_MINUTES",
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
    const client = new PhoenixMarketStreamClient(symbol, "FIVE_MINUTES", (next) => {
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
    clientRef.current?.setMarket(symbol, "FIVE_MINUTES");
  }, [symbol]);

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
      id: ++mirrorCounterRef.current,
      symbol: nextSym,
      isLong: req.isLong,
      leverage: req.leverage,
      venue: "phoenix",
    });
    setSettingsOpen(false);
    setActiveTab("trade");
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
          setActiveTab("trade");
        }}
        onExpandAndMirror={handleMirrorIntent}
        onFocusPhoenixTab={handleOpenPhoenixPro}
        onPinOnTop={onPinOnTop}
        onClose={onClose}
      />
    );
  }

  const isFloatingSurface = surface === "overlay";
  const body = (
    <div style={{ display: "flex", flexDirection: "column", gap: 13 }}>
      {/* Top Unified Header Bar */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
        }}
      >
        <GlassSegmented
          ariaLabel="Calovan view"
          value={activeTab}
          onChange={(next) => {
            setSettingsOpen(false);
            setActiveTab(next);
          }}
          options={[
            { value: "trade", label: "Trade", accent: "lime" },
            {
              value: "room",
              label: (
                <>
                  {room && (
                    <span
                      className={room.connected ? "cal-dot-live" : "cal-dot-offline"}
                      style={{ width: 6, height: 6 }}
                    />
                  )}
                  <span>{room ? `Room · ${roomCount}` : "Room"}</span>
                </>
              ),
              accent: "neutral",
            },
          ]}
        />

        <div style={{ display: "flex", alignItems: "center", gap: 5, flexShrink: 0 }}>
          {/* Clean 1-Click / Wallet Status Pill (zero "Option 1 / Option 2" jargon) */}
          <button
            type="button"
            className={`cal-lg-chip ${oneClickReady ? "cal-lg-chip--lime" : ""}`}
            style={{ height: 28, padding: "0 9px", fontSize: 11 }}
            title={
              oneClickReady
                ? "1-Click trading active — click to manage key"
                : "Trades confirm in your browser wallet — click to enable 1-Click"
            }
            onClick={() => setSettingsOpen((v) => !v)}
          >
            {oneClickReady ? <Zap size={11} /> : <Wallet size={11} />}
            <span>{oneClickReady ? "1-Click" : "Wallet"}</span>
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
      </div>

      {/* Main Content Body */}
      {settingsOpen ? (
        <SettingsSheet
          snapshot={snapshot}
          onSendMessage={onSendMessage}
          onDetectWallet={onDetectWallet}
          onClose={() => setSettingsOpen(false)}
        />
      ) : activeTab === "trade" ? (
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
      ) : (
        <RoomPanel
          snapshot={snapshot}
          currentMarketSymbol={symbol}
          onSendMessage={async (m) => {
            await onSendMessage(m);
          }}
          onMirrorIntent={handleMirrorIntent}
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

  // On Phoenix overlay popover, wrap in a genuine liquidglass.dev optical surface refracting the chart!
  if (isFloatingSurface) {
    return (
      <GlassSurface
        radius={24}
        refraction={20}
        bezel={0.28}
        blur={8}
        specular={0.5}
        tone={activeTab === "room" ? "cyan" : "obsidian"}
        style={{ padding: 15 }}
      >
        {body}
      </GlassSurface>
    );
  }

  // Popup, Side Panel, and PiP sit on the subtle ambient obsidian stage with a Liquid Glass frame
  return (
    <div
      className="cal-glass-stage cal-scroll"
      style={{
        height: surface === "pip" ? "100%" : undefined,
        minHeight: surface === "sidepanel" ? "100vh" : surface === "popup" ? undefined : "100%",
        padding: 12,
        display: "flex",
        flexDirection: "column",
      }}
    >
      <GlassSurface
        radius={24}
        refraction={18}
        bezel={0.26}
        blur={10}
        specular={0.48}
        tone={activeTab === "room" ? "cyan" : "obsidian"}
        style={{ padding: 15, flex: surface === "pip" ? 1 : undefined }}
      >
        {body}
      </GlassSurface>
    </div>
  );
};
