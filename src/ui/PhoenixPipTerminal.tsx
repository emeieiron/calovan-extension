import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  KeyRound,
  Layers,
  Mic,
  MicOff,
  Pin,
  Radio,
  ShieldCheck,
  X,
  Zap,
} from "lucide-react";
import { resolvePhoenixExecutionRoute } from "../background/hybridExecutionPolicy";
import { lookupAssetMetadata, useAssetCatalog } from "../shared/assetCatalog";
import type {
  BackgroundResponse,
  OrderPrefillRequest,
  OrderPrefillResult,
  PhoenixOrderExecutionResult,
  UiToBackgroundMessage,
} from "../shared/extensionMessages";
import {
  formatPrice,
  formatSignedPercent,
  roomParticipantDisplayLabel,
} from "../shared/identicon";
import { computePositionRoePercent, normalizeBaseSymbol } from "../shared/roomReducer";
import {
  QUICK_TIMEFRAMES,
  ROOM_REACTIONS,
  TIMEFRAME_LABELS,
  type ChartTimeframe,
  type ExtensionStateSnapshot,
  type SyncedChartDrawing,
} from "../shared/roomTypes";
import {
  PhoenixMarketStreamClient,
  type PhoenixStreamSnapshot,
} from "../venues/phoenix/phoenixMarketStream";
import { AssetIcon } from "./AssetIcon";
import { IntentTradePanel } from "./IntentTradePanel";
import { Jupiter5mPredictPanel } from "./Jupiter5mPredictPanel";
import { PhoenixPipMiniChart } from "./PhoenixPipMiniChart";
import { PipExecutionDrawer } from "./PipExecutionDrawer";

interface PhoenixPipTerminalProps {
  snapshot: ExtensionStateSnapshot;
  initialMarketSymbol: string;
  pipWindow: Window | null;
  onSendMessage: (msg: UiToBackgroundMessage) => Promise<unknown> | void;
  onExecuteOrder: (
    request: OrderPrefillRequest,
  ) => Promise<OrderPrefillResult | undefined>;
  onFocusPhoenixTab: (symbol: string) => void;
  onPinOnTop?: () => void;
  onClose: () => void;
}

const FALLBACK_MARKETS = ["SOL", "BTC", "ETH", "HYPE", "DOGE", "AVAX", "BNB", "MSTR", "LTC"];
const HOLD_DURATION_MS = 600;

function formatCompactUsd(val: number): string {
  if (!Number.isFinite(val) || val <= 0) return "—";
  if (val >= 1_000_000_000) return `$${(val / 1_000_000_000).toFixed(2)}B`;
  if (val >= 1_000_000) return `$${(val / 1_000_000).toFixed(2)}M`;
  if (val >= 1_000) return `$${(val / 1_000).toFixed(1)}K`;
  return `$${val.toFixed(0)}`;
}

function formatEditablePrice(price: number): string {
  if (!Number.isFinite(price) || price <= 0) return "";
  if (price >= 100) return price.toFixed(2);
  if (price >= 1) return price.toFixed(3);
  return price.toFixed(4);
}

export const PhoenixPipTerminal: React.FC<PhoenixPipTerminalProps> = ({
  snapshot,
  initialMarketSymbol,
  pipWindow,
  onSendMessage,
  onExecuteOrder,
  onFocusPhoenixTab,
  onPinOnTop,
  onClose,
}) => {
  const { room, voice } = snapshot;
  const [symbol, setSymbol] = useState(
    () => normalizeBaseSymbol(room?.marketSymbol || initialMarketSymbol) || "SOL",
  );
  const [timeframe, setTimeframe] = useState<ChartTimeframe>(
    () => room?.viewport.timeframe ?? "FIVE_MINUTES",
  );
  const [stream, setStream] = useState<PhoenixStreamSnapshot>({
    symbol,
    timeframe,
    connected: false,
    loadingCandles: true,
    markets: [],
    stats: null,
    book: null,
    candles: [],
    error: null,
  });

  // Mode switcher (Calovan Intent Trade vs Pro Phoenix Perps vs Jupiter 5m Predictions) + Hybrid Wallet Drawer
  const [activeTab, setActiveTab] = useState<"intent" | "perps" | "predict5m">("intent");
  const [walletDrawerOpen, setWalletDrawerOpen] = useState(false);
  const [marketMenuOpen, setMarketMenuOpen] = useState(false);
  const assetCatalog = useAssetCatalog();

  // Trade ticket state
  const [isLong, setIsLong] = useState(true);
  const [orderType, setOrderType] = useState<"market" | "limit">("limit");
  const [entryDraft, setEntryDraft] = useState("");
  const [sizeDraft, setSizeDraft] = useState("");
  const [tpSlOpen, setTpSlOpen] = useState(false);
  const [tpDraft, setTpDraft] = useState("");
  const [slDraft, setSlDraft] = useState("");
  const [depthOpen, setDepthOpen] = useState(false);
  const [holdGuardEnabled, setHoldGuardEnabled] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<OrderPrefillResult | null>(null);
  const [execFeedback, setExecFeedback] = useState<PhoenixOrderExecutionResult | null>(null);
  const [execError, setExecError] = useState<string | null>(null);

  // Deliberate 600ms hold-to-execute progress state (prevents stray clicks in Direct Execute mode)
  const [holdProgress, setHoldProgress] = useState(0);
  const holdRafRef = useRef<number | null>(null);
  const holdStartRef = useRef<number>(0);

  const clientRef = useRef<PhoenixMarketStreamClient | null>(null);

  // Start direct Phoenix REST + WebSocket market stream strictly for PiP
  useEffect(() => {
    const client = new PhoenixMarketStreamClient(symbol, timeframe, (next) => {
      setStream(next);
    });
    clientRef.current = client;
    client.start();
    return () => {
      client.destroy();
      clientRef.current = null;
    };
    // Mount once; market/timeframe changes call client.setMarket() below
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    clientRef.current?.setMarket(symbol, timeframe);
  }, [symbol, timeframe]);

  // Follow room market switches automatically when in a room
  useEffect(() => {
    if (room?.marketSymbol) {
      const next = normalizeBaseSymbol(room.marketSymbol);
      if (next && next !== symbol) {
        setSymbol(next);
        setEntryDraft("");
        setTpDraft("");
        setSlDraft("");
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [room?.marketSymbol]);

  const markPrice =
    stream.stats?.markPrice ??
    stream.book?.midPrice ??
    snapshot.markPrices[symbol.toUpperCase()] ??
    (stream.candles.length > 0 ? stream.candles[stream.candles.length - 1].close : 0);

  // Keep PiP OS window title live with current ticker + price
  useEffect(() => {
    if (!pipWindow || pipWindow.closed) return;
    const pricePart = markPrice > 0 ? ` ${formatPrice(markPrice)}` : "";
    pipWindow.document.title = `${symbol}${pricePart} · Calovan Phoenix PiP`;
  }, [pipWindow, symbol, markPrice]);

  const marketOptions = useMemo(() => {
    if (stream.markets.length > 0) {
      return stream.markets.map((m) => m.symbol.toUpperCase());
    }
    return FALLBACK_MARKETS;
  }, [stream.markets]);

  const roomMatchesSymbol =
    Boolean(room) && normalizeBaseSymbol(room!.marketSymbol) === normalizeBaseSymbol(symbol);

  const roomSetups = useMemo(
    () =>
      roomMatchesSymbol
        ? (room?.drawings ?? []).filter(
            (d): d is Extract<SyncedChartDrawing, { type: "position_setup" }> =>
              d.type === "position_setup",
          )
        : [],
    [room?.drawings, roomMatchesSymbol],
  );

  const parsedEntry = Number(entryDraft);
  const parsedSize = Number(sizeDraft);
  const parsedTp = Number(tpDraft);
  const parsedSl = Number(slDraft);
  const effectiveEntry =
    orderType === "limit" && Number.isFinite(parsedEntry) && parsedEntry > 0
      ? parsedEntry
      : markPrice;
  const estimatedNotional =
    Number.isFinite(parsedSize) && parsedSize > 0 && effectiveEntry > 0
      ? parsedSize * effectiveEntry
      : 0;

  const rewardRiskRatio = useMemo(() => {
    if (
      !effectiveEntry ||
      !Number.isFinite(parsedTp) ||
      !Number.isFinite(parsedSl) ||
      parsedTp <= 0 ||
      parsedSl <= 0
    ) {
      return null;
    }
    const risk = Math.abs(effectiveEntry - parsedSl);
    const reward = Math.abs(parsedTp - effectiveEntry);
    if (risk <= 1e-9) return null;
    return reward / risk;
  }, [effectiveEntry, parsedTp, parsedSl]);

  const applyRoomSetupToTicket = (setup: Extract<SyncedChartDrawing, { type: "position_setup" }>) => {
    const setupIsLong = setup.targetPrice >= setup.entryPrice;
    setIsLong(setupIsLong);
    setOrderType("limit");
    setEntryDraft(formatEditablePrice(setup.entryPrice));
    setTpDraft(formatEditablePrice(setup.targetPrice));
    setSlDraft(formatEditablePrice(setup.stopPrice));
    setTpSlOpen(true);
  };

  const snapLimitPrice = (price: number) => {
    setOrderType("limit");
    setEntryDraft(formatEditablePrice(price));
  };

  // Refresh PiP wallet / delegation balances once when PiP opens if configured
  useEffect(() => {
    if (snapshot.pipWallet.configured && snapshot.pipWallet.lastCheckedAtMs === null) {
      void onSendMessage({ type: "PIP_WALLET_REFRESH_STATUS" });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [snapshot.pipWallet.configured]);

  const phoenixRouteDecision = useMemo(
    () =>
      resolvePhoenixExecutionRoute(
        snapshot.pipWallet,
        snapshot.preferences.walletAddress,
      ),
    [snapshot.pipWallet, snapshot.preferences.walletAddress],
  );
  const isPhoenixOption2 = phoenixRouteDecision.route === "option2_local";

  const triggerHybridPhoenixTrade = async () => {
    if (submitting) return;
    if (!Number.isFinite(parsedSize) || parsedSize <= 0) {
      setExecError(`Enter a positive ${symbol} size first.`);
      return;
    }
    if (orderType === "limit" && (!Number.isFinite(parsedEntry) || parsedEntry <= 0) && markPrice <= 0) {
      setExecError("Enter a valid limit price.");
      return;
    }
    setSubmitting(true);
    setFeedback(null);
    setExecFeedback(null);
    setExecError(null);
    try {
      const res = (await onSendMessage({
        type: "PHOENIX_EXECUTE_PIP_ORDER",
        order: {
          symbol,
          isLong,
          orderType,
          sizeBase: sizeDraft.trim(),
          ...(orderType === "limit"
            ? {
                limitPriceUsd:
                  Number.isFinite(parsedEntry) && parsedEntry > 0 ? parsedEntry : markPrice,
              }
            : {}),
          ...(markPrice > 0 ? { markPriceUsd: markPrice } : {}),
          ...(tpSlOpen && Number.isFinite(parsedTp) && parsedTp > 0
            ? { takeProfitPrice: parsedTp }
            : {}),
          ...(tpSlOpen && Number.isFinite(parsedSl) && parsedSl > 0
            ? { stopLossPrice: parsedSl }
            : {}),
        },
      })) as BackgroundResponse | undefined;

      if (res?.ok && res.phoenixExecution) {
        setExecFeedback(res.phoenixExecution);
      } else if (res && !res.ok) {
        setExecError(res.error);
      } else {
        setExecError("Could not reach Calovan execution service.");
      }
    } catch (err) {
      setExecError(err instanceof Error ? err.message : "Phoenix order execution failed.");
    } finally {
      setSubmitting(false);
    }
  };

  const triggerStageOnTab = async () => {
    if (submitting) return;
    setSubmitting(true);
    setFeedback(null);
    setExecFeedback(null);
    setExecError(null);
    try {
      const req: OrderPrefillRequest = {
        marketId: symbol,
        isLong,
        orderType,
        ...(orderType === "limit" && Number.isFinite(parsedEntry) && parsedEntry > 0
          ? { entryPrice: parsedEntry }
          : {}),
        ...(sizeDraft.trim() ? { size: sizeDraft.trim() } : {}),
        ...(tpSlOpen && Number.isFinite(parsedTp) && parsedTp > 0 ? { targetPrice: parsedTp } : {}),
        ...(tpSlOpen && Number.isFinite(parsedSl) && parsedSl > 0 ? { stopPrice: parsedSl } : {}),
        autoSubmit: false,
        focusTab: true,
      };
      const result = await onExecuteOrder(req);
      if (result) {
        setFeedback(result);
      } else {
        setFeedback({
          appliedFields: [],
          missingFields: [],
          fallbackCopyText: `${isLong ? "LONG" : "SHORT"} ${symbol}`,
          submitted: false,
          submitNote: "Staged on Phoenix tab.",
        });
      }
    } finally {
      setSubmitting(false);
    }
  };

  const cancelHold = () => {
    if (holdRafRef.current !== null) {
      const cancelFn = pipWindow?.cancelAnimationFrame?.bind(pipWindow) ?? window.cancelAnimationFrame;
      cancelFn(holdRafRef.current);
      holdRafRef.current = null;
    }
    setHoldProgress(0);
  };

  const startHoldToExecute = () => {
    if (submitting) return;
    cancelHold();
    holdStartRef.current = performance.now();
    const rafFn = pipWindow?.requestAnimationFrame?.bind(pipWindow) ?? window.requestAnimationFrame;

    const tick = (now: number) => {
      const pct = Math.min(1, (now - holdStartRef.current) / HOLD_DURATION_MS);
      setHoldProgress(pct);
      if (pct >= 1) {
        holdRafRef.current = null;
        setHoldProgress(0);
        void triggerHybridPhoenixTrade();
        return;
      }
      holdRafRef.current = rafFn(tick);
    };
    holdRafRef.current = rafFn(tick);
  };

  useEffect(() => {
    return () => cancelHold();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!marketMenuOpen) return;
    const doc = pipWindow?.document ?? document;
    const onClose = () => setMarketMenuOpen(false);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMarketMenuOpen(false);
    };
    doc.addEventListener("click", onClose);
    doc.addEventListener("keydown", onKey);
    return () => {
      doc.removeEventListener("click", onClose);
      doc.removeEventListener("keydown", onKey);
    };
  }, [marketMenuOpen, pipWindow]);

  const change24h = stream.stats?.change24hPercent ?? null;
  const accentSide = isLong ? "#C4F564" : "#FF766B";

  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        height: "100%",
        width: "100%",
        background: "#000000",
        color: "#F5F5F5",
        overflow: "hidden",
      }}
    >
      {/* 1. Compact Header */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 6,
          padding: "7px 8px",
          background: "#0B0B0B",
          borderBottom: "1px solid #1C1C1C",
          flexShrink: 0,
          position: "relative",
          zIndex: 25,
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 6,
            flex: 1,
            minWidth: 0,
          }}
        >
          <span
            className={stream.connected ? "cal-dot-live" : "cal-dot-offline"}
            style={{ flexShrink: 0 }}
          />
          <div style={{ position: "relative", flexShrink: 0 }}>
            <button
              type="button"
              aria-label="Select Phoenix market"
              aria-expanded={marketMenuOpen}
              onClick={(e) => {
                e.stopPropagation();
                setMarketMenuOpen((v) => !v);
              }}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 5,
                background: "#161616",
                color: "#F5F5F5",
                border: `1px solid ${marketMenuOpen ? "#C4F564" : "#2A2A2A"}`,
                borderRadius: 8,
                padding: "2px 6px 2px 4px",
                fontSize: 11,
                fontWeight: 700,
                cursor: "pointer",
                whiteSpace: "nowrap",
              }}
            >
              <AssetIcon symbol={symbol} size={15} />
              <span>{symbol}</span>
              <ChevronDown size={11} color="#8B8D89" />
            </button>

            {marketMenuOpen && (
              <div
                onClick={(e) => e.stopPropagation()}
                style={{
                  position: "absolute",
                  top: "calc(100% + 5px)",
                  left: 0,
                  zIndex: 40,
                  minWidth: 168,
                  maxHeight: 220,
                  overflowY: "auto",
                  background: "#141414",
                  border: "1px solid #2A2A2A",
                  borderRadius: 11,
                  padding: 4,
                  boxShadow: "0 12px 28px rgba(0,0,0,0.72)",
                  display: "flex",
                  flexDirection: "column",
                  gap: 2,
                }}
              >
                {marketOptions.map((m) => {
                  const selected = m === symbol;
                  const meta = lookupAssetMetadata(assetCatalog, m);
                  const subtitle =
                    meta?.name && meta.name.toUpperCase() !== m.toUpperCase() ? meta.name : null;
                  return (
                    <button
                      key={m}
                      type="button"
                      onClick={() => {
                        setSymbol(m);
                        setEntryDraft("");
                        setTpDraft("");
                        setSlDraft("");
                        setMarketMenuOpen(false);
                      }}
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 8,
                        padding: "6px 8px",
                        borderRadius: 8,
                        border: "none",
                        background: selected ? "#222222" : "transparent",
                        color: selected ? "#F5F5F5" : "#D4D4D4",
                        fontSize: 12,
                        fontWeight: 600,
                        textAlign: "left",
                        cursor: "pointer",
                      }}
                    >
                      <span
                        style={{
                          display: "inline-flex",
                          alignItems: "center",
                          gap: 7,
                          minWidth: 0,
                          overflow: "hidden",
                        }}
                      >
                        <AssetIcon symbol={m} size={18} />
                        <span style={{ fontWeight: 700, flexShrink: 0 }}>{m}</span>
                        {subtitle && (
                          <span
                            style={{
                              fontSize: 10,
                              color: "#8B8D89",
                              fontWeight: 500,
                              overflow: "hidden",
                              textOverflow: "ellipsis",
                              whiteSpace: "nowrap",
                            }}
                          >
                            {subtitle}
                          </span>
                        )}
                      </span>
                      {selected && <Check size={13} color="#C4F564" style={{ flexShrink: 0 }} />}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          <div
            style={{
              display: "flex",
              alignItems: "baseline",
              gap: 4,
              minWidth: 0,
              overflow: "hidden",
              whiteSpace: "nowrap",
            }}
          >
            <span className="cal-tabular" style={{ fontSize: 13, fontWeight: 700, flexShrink: 0 }}>
              {markPrice > 0 ? formatPrice(markPrice) : "—"}
            </span>
            {change24h !== null && (
              <span
                className="cal-tabular"
                style={{
                  fontSize: 10,
                  fontWeight: 600,
                  color: change24h >= 0 ? "#C4F564" : "#FF766B",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                }}
              >
                {formatSignedPercent(change24h)}
              </span>
            )}
          </div>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 3, flexShrink: 0 }}>
          {room && (
            <>
              <span
                className="cal-tabular"
                title={`Calovan Room ${room.roomId}`}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 3,
                  fontSize: 9,
                  fontWeight: 700,
                  color: "#C4F564",
                  background: "rgba(196, 245, 100, 0.12)",
                  border: "1px solid rgba(196, 245, 100, 0.3)",
                  padding: "2px 5px",
                  borderRadius: 999,
                }}
              >
                <Radio size={9} />
                {room.roomId}
              </span>
              <button
                type="button"
                title={voice.micMuted ? "Unmute room voice" : "Mute room voice"}
                onClick={() => void onSendMessage({ type: "TOGGLE_MIC" })}
                style={{
                  width: 24,
                  height: 24,
                  borderRadius: 999,
                  border: `1px solid ${voice.micMuted ? "#2A2A2A" : "#C4F564"}`,
                  background: voice.micMuted ? "#1A1A1A" : "#C4F564",
                  color: voice.micMuted ? "#F5F5F5" : "#0A0A0A",
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                {voice.micMuted ? <MicOff size={11} /> : <Mic size={11} />}
              </button>
            </>
          )}
          {onPinOnTop && (
            <button
              type="button"
              className="cal-btn-ghost"
              title="Pin as OS-level Always-On-Top Picture-in-Picture"
              onClick={onPinOnTop}
              style={{
                padding: room ? 4 : "3px 5px",
                display: "inline-flex",
                alignItems: "center",
                gap: 3,
                color: "#64D9E7",
                fontSize: 10,
                fontWeight: 600,
              }}
            >
              <Pin size={11} />
              {!room && <span>Pin</span>}
            </button>
          )}
          <button
            type="button"
            className="cal-btn-ghost"
            title="Configure 1-Click Session Key & PiP Quick Wallet"
            onClick={() => setWalletDrawerOpen((v) => !v)}
            style={{
              padding: room ? 4 : "3px 5px",
              display: "inline-flex",
              alignItems: "center",
              gap: 3,
              color:
                walletDrawerOpen || snapshot.pipWallet.unlocked ? "#C4F564" : "#A3A3A3",
              fontSize: 10,
              fontWeight: 600,
            }}
          >
            <KeyRound size={11} />
            {!room && <span>{snapshot.pipWallet.unlocked ? "1-Click" : "Keys"}</span>}
          </button>
          <button
            type="button"
            className="cal-btn-ghost"
            title="Jump to Phoenix tab"
            onClick={() => onFocusPhoenixTab(symbol)}
            style={{ padding: 4 }}
          >
            <ExternalLink size={13} />
          </button>
          <button
            type="button"
            className="cal-btn-ghost"
            title="Close Picture-in-Picture"
            onClick={onClose}
            style={{ padding: 4 }}
          >
            <X size={14} />
          </button>
        </div>
      </div>

      {/* 2. Live Phoenix Telemetry Micro-Strip */}
      <div
        className="cal-tabular"
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 6,
          padding: "4px 10px",
          background: "#070707",
          borderBottom: "1px solid #161616",
          fontSize: 10,
          color: "#8B8D89",
          flexShrink: 0,
        }}
      >
        <span>
          Vol <strong style={{ color: "#D4D4D4" }}>{formatCompactUsd(stream.stats?.dayVolumeUsd ?? 0)}</strong>
        </span>
        <span>
          OI{" "}
          <strong style={{ color: "#D4D4D4" }}>
            {stream.stats?.openInterest ? `${Math.round(stream.stats.openInterest).toLocaleString()} ${symbol}` : "—"}
          </strong>
        </span>
        <span>
          1h Fund{" "}
          <strong
            style={{
              color:
                (stream.stats?.fundingRate1hPercent ?? 0) >= 0 ? "#C4F564" : "#FF766B",
            }}
          >
            {stream.stats?.fundingRate1hPercent !== null &&
            stream.stats?.fundingRate1hPercent !== undefined
              ? `${stream.stats.fundingRate1hPercent >= 0 ? "+" : ""}${stream.stats.fundingRate1hPercent.toFixed(4)}%`
              : "—"}
          </strong>
        </span>
        <span>
          Spd{" "}
          <strong style={{ color: "#D4D4D4" }}>
            {stream.book?.spreadBps !== null && stream.book?.spreadBps !== undefined
              ? `${stream.book.spreadBps.toFixed(1)}bp`
              : "—"}
          </strong>
        </span>
      </div>

      {/* Scrollable Body */}
      <div
        className="cal-scroll"
        style={{
          flex: 1,
          display: "flex",
          flexDirection: "column",
          gap: 10,
          padding: "10px 10px 12px",
        }}
      >
        {/* 3. Live Mini Candlestick Chart + Timeframe Strip */}
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
            <div style={{ display: "flex", gap: 4 }}>
              {QUICK_TIMEFRAMES.map((tf) => {
                const active = tf === timeframe;
                return (
                  <button
                    key={tf}
                    type="button"
                    onClick={() => setTimeframe(tf)}
                    style={{
                      height: 22,
                      padding: "0 7px",
                      borderRadius: 6,
                      border: `1px solid ${active ? "#C4F564" : "#222222"}`,
                      background: active ? "rgba(196, 245, 100, 0.14)" : "#121212",
                      color: active ? "#C4F564" : "#8B8D89",
                      fontSize: 10,
                      fontWeight: 600,
                    }}
                  >
                    {TIMEFRAME_LABELS[tf]}
                  </button>
                );
              })}
            </div>
            <button
              type="button"
              className="cal-btn-ghost"
              onClick={() => setDepthOpen((v) => !v)}
              style={{
                fontSize: 10,
                padding: "2px 6px",
                display: "inline-flex",
                alignItems: "center",
                gap: 4,
                color: depthOpen ? "#64D9E7" : "#8B8D89",
              }}
            >
              <Layers size={11} />
              Book
            </button>
          </div>

          <PhoenixPipMiniChart
            candles={stream.candles}
            markPrice={markPrice}
            loading={stream.loadingCandles}
            drawings={roomMatchesSymbol ? room?.drawings ?? [] : []}
            positions={roomMatchesSymbol ? room?.positions ?? [] : []}
            participants={room?.participants ?? []}
            hostWindow={pipWindow}
            onPickPrice={activeTab === "perps" ? snapLimitPrice : undefined}
          />
        </div>

        {/* Mode Switcher: Calovan Intent vs Phoenix Perps vs Jupiter 5m */}
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "1fr 1fr 1fr",
            gap: 4,
            padding: 3,
            borderRadius: 10,
            background: "#0E0E0E",
            border: "1px solid #1E1E1E",
          }}
        >
          <button
            type="button"
            onClick={() => setActiveTab("intent")}
            style={{
              height: 28,
              borderRadius: 7,
              border: "none",
              background:
                activeTab === "intent" ? "rgba(196, 245, 100, 0.16)" : "transparent",
              color: activeTab === "intent" ? "#C4F564" : "#8B8D89",
              fontSize: 11,
              fontWeight: 700,
            }}
          >
            Intent
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("perps")}
            style={{
              height: 28,
              borderRadius: 7,
              border: "none",
              background: activeTab === "perps" ? "#222222" : "transparent",
              color: activeTab === "perps" ? "#F5F5F5" : "#8B8D89",
              fontSize: 11,
              fontWeight: 700,
            }}
          >
            Perps
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("predict5m")}
            style={{
              height: 28,
              borderRadius: 7,
              border: "none",
              background:
                activeTab === "predict5m" ? "rgba(100, 217, 231, 0.16)" : "transparent",
              color: activeTab === "predict5m" ? "#64D9E7" : "#8B8D89",
              fontSize: 11,
              fontWeight: 700,
            }}
          >
            5m Predict
          </button>
        </div>

        {walletDrawerOpen && (
          <PipExecutionDrawer
            pipWallet={snapshot.pipWallet}
            mainWallet={snapshot.preferences.walletAddress}
            solanaRpcUrl={snapshot.preferences.solanaRpcUrl}
            onSendMessage={onSendMessage}
            onClose={() => setWalletDrawerOpen(false)}
          />
        )}

        {activeTab === "intent" ? (
          <IntentTradePanel
            symbol={symbol}
            markPrice={markPrice}
            markets={stream.markets}
            marketOptions={marketOptions}
            walletAddress={snapshot.preferences.walletAddress}
            pipWallet={snapshot.pipWallet}
            onSelectSymbol={(nextSym) => {
              const clean = normalizeBaseSymbol(nextSym);
              if (clean && clean !== symbol) {
                setSymbol(clean);
                setEntryDraft("");
                setTpDraft("");
                setSlDraft("");
              }
            }}
            onOpenWalletSetup={() => setWalletDrawerOpen(true)}
            onSendMessage={onSendMessage}
          />
        ) : activeTab === "predict5m" ? (
          <Jupiter5mPredictPanel
            activeSymbol={symbol}
            walletAddress={snapshot.preferences.walletAddress}
            pipWallet={snapshot.pipWallet}
            onOpenWalletSetup={() => setWalletDrawerOpen(true)}
            onSelectSymbol={(nextSym) => {
              if (nextSym && nextSym !== symbol) {
                setSymbol(nextSym);
                setTimeframe("FIVE_MINUTES");
              }
            }}
            onSendMessage={onSendMessage}
          />
        ) : (
          <>
        {/* 4. Interactive Live BBO + Optional L2 Book Depth */}
        {stream.book && (
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 6 }}>
              <button
                type="button"
                className="cal-tabular"
                disabled={!stream.book.bestBid}
                onClick={() => stream.book?.bestBid && snapLimitPrice(stream.book.bestBid)}
                style={{
                  height: 26,
                  borderRadius: 8,
                  border: "1px solid rgba(196, 245, 100, 0.25)",
                  background: "rgba(196, 245, 100, 0.06)",
                  color: "#C4F564",
                  fontSize: 11,
                  fontWeight: 600,
                }}
              >
                BID {stream.book.bestBid ? formatEditablePrice(stream.book.bestBid) : "—"}
              </button>
              <button
                type="button"
                className="cal-tabular"
                disabled={!stream.book.midPrice}
                onClick={() => stream.book?.midPrice && snapLimitPrice(stream.book.midPrice)}
                style={{
                  height: 26,
                  borderRadius: 8,
                  border: "1px solid #262626",
                  background: "#131313",
                  color: "#D4D4D4",
                  fontSize: 11,
                  fontWeight: 600,
                }}
              >
                MID {stream.book.midPrice ? formatEditablePrice(stream.book.midPrice) : "—"}
              </button>
              <button
                type="button"
                className="cal-tabular"
                disabled={!stream.book.bestAsk}
                onClick={() => stream.book?.bestAsk && snapLimitPrice(stream.book.bestAsk)}
                style={{
                  height: 26,
                  borderRadius: 8,
                  border: "1px solid rgba(255, 118, 107, 0.25)",
                  background: "rgba(255, 118, 107, 0.06)",
                  color: "#FF766B",
                  fontSize: 11,
                  fontWeight: 600,
                }}
              >
                ASK {stream.book.bestAsk ? formatEditablePrice(stream.book.bestAsk) : "—"}
              </button>
            </div>

            {depthOpen && (
              <div
                className="cal-tabular"
                style={{
                  display: "grid",
                  gridTemplateColumns: "1fr 1fr",
                  gap: 8,
                  padding: "6px 8px",
                  borderRadius: 10,
                  background: "#0B0B0B",
                  border: "1px solid #1C1C1C",
                  fontSize: 10,
                }}
              >
                <div style={{ display: "flex", flexDirection: "column", gap: 3 }}>
                  <div style={{ color: "#737373", display: "flex", justifyContent: "space-between" }}>
                    <span>Bid</span>
                    <span>Size</span>
                  </div>
                  {stream.book.bids.slice(0, 4).map((lvl, i) => (
                    <button
                      key={`b-${i}`}
                      type="button"
                      onClick={() => snapLimitPrice(lvl.price)}
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        background: "transparent",
                        border: "none",
                        padding: "1px 0",
                        color: "#C4F564",
                        fontSize: 10,
                      }}
                    >
                      <span>{formatEditablePrice(lvl.price)}</span>
                      <span style={{ color: "#A3A3A3" }}>{lvl.size.toFixed(1)}</span>
                    </button>
                  ))}
                </div>
                <div style={{ display: "flex", flexDirection: "column", gap: 3 }}>
                  <div style={{ color: "#737373", display: "flex", justifyContent: "space-between" }}>
                    <span>Ask</span>
                    <span>Size</span>
                  </div>
                  {stream.book.asks.slice(0, 4).map((lvl, i) => (
                    <button
                      key={`a-${i}`}
                      type="button"
                      onClick={() => snapLimitPrice(lvl.price)}
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        background: "transparent",
                        border: "none",
                        padding: "1px 0",
                        color: "#FF766B",
                        fontSize: 10,
                      }}
                    >
                      <span>{formatEditablePrice(lvl.price)}</span>
                      <span style={{ color: "#A3A3A3" }}>{lvl.size.toFixed(1)}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {/* 5. Custom Phoenix Order Ticket (Remote Proxy to Live Phoenix Tab) */}
        <div
          className="cal-card"
          style={{
            padding: 10,
            background: "#0D0D0D",
            borderColor: "#1F1F1F",
            display: "flex",
            flexDirection: "column",
            gap: 8,
          }}
        >
          {/* Room Shared Setup Quick-Fill Strip */}
          {roomSetups.length > 0 && (
            <div style={{ display: "flex", gap: 5, flexWrap: "wrap" }}>
              {roomSetups.slice(0, 3).map((s) => {
                const sLong = s.targetPrice >= s.entryPrice;
                const risk = Math.abs(s.entryPrice - s.stopPrice);
                const rr = risk > 1e-9 ? (Math.abs(s.targetPrice - s.entryPrice) / risk).toFixed(1) : "—";
                return (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => applyRoomSetupToTicket(s)}
                    style={{
                      height: 24,
                      padding: "0 8px",
                      borderRadius: 999,
                      border: `1px solid ${sLong ? "rgba(196,245,100,0.4)" : "rgba(255,118,107,0.4)"}`,
                      background: sLong ? "rgba(196,245,100,0.09)" : "rgba(255,118,107,0.09)",
                      color: sLong ? "#C4F564" : "#FF766B",
                      fontSize: 10,
                      fontWeight: 600,
                    }}
                  >
                    Fill {sLong ? "LONG" : "SHORT"} {rr}R @ {formatEditablePrice(s.entryPrice)}
                  </button>
                );
              })}
            </div>
          )}

          {/* Side + Market/Limit Controls */}
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6 }}>
            <button
              type="button"
              onClick={() => setIsLong(true)}
              style={{
                height: 32,
                borderRadius: 10,
                border: `1px solid ${isLong ? "#C4F564" : "#262626"}`,
                background: isLong ? "#C4F564" : "#151515",
                color: isLong ? "#0A0A0A" : "#A3A3A3",
                fontWeight: 700,
                fontSize: 12,
              }}
            >
              Long / Buy
            </button>
            <button
              type="button"
              onClick={() => setIsLong(false)}
              style={{
                height: 32,
                borderRadius: 10,
                border: `1px solid ${!isLong ? "#FF766B" : "#262626"}`,
                background: !isLong ? "#FF766B" : "#151515",
                color: !isLong ? "#0A0A0A" : "#A3A3A3",
                fontWeight: 700,
                fontSize: 12,
              }}
            >
              Short / Sell
            </button>
          </div>

          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
            <div style={{ display: "inline-flex", background: "#151515", borderRadius: 8, padding: 2 }}>
              {(["limit", "market"] as const).map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => setOrderType(t)}
                  style={{
                    height: 24,
                    padding: "0 10px",
                    borderRadius: 6,
                    border: "none",
                    background: orderType === t ? "#262626" : "transparent",
                    color: orderType === t ? "#F5F5F5" : "#8B8D89",
                    fontSize: 11,
                    fontWeight: 600,
                    textTransform: "capitalize",
                  }}
                >
                  {t}
                </button>
              ))}
            </div>
            <button
              type="button"
              className="cal-btn-ghost"
              onClick={() => setTpSlOpen((v) => !v)}
              style={{
                fontSize: 11,
                padding: "2px 6px",
                display: "inline-flex",
                alignItems: "center",
                gap: 4,
                color: tpSlOpen ? "#64D9E7" : "#A3A3A3",
              }}
            >
              TP / SL
              {tpSlOpen ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
            </button>
          </div>

          {/* Entry Price & Order Size Inputs */}
          <div style={{ display: "grid", gridTemplateColumns: orderType === "limit" ? "1fr 1fr" : "1fr", gap: 6 }}>
            {orderType === "limit" && (
              <label style={{ display: "flex", flexDirection: "column", gap: 3, fontSize: 10, color: "#8B8D89" }}>
                <span>Limit Price (USD)</span>
                <input
                  type="text"
                  inputMode="decimal"
                  className="cal-input cal-tabular"
                  style={{ height: 34, fontSize: 12, padding: "0 10px" }}
                  placeholder={markPrice > 0 ? formatEditablePrice(markPrice) : "0.00"}
                  value={entryDraft}
                  onChange={(e) => setEntryDraft(e.target.value)}
                />
              </label>
            )}
            <label style={{ display: "flex", flexDirection: "column", gap: 3, fontSize: 10, color: "#8B8D89" }}>
              <span style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                  <AssetIcon symbol={symbol} size={12} />
                  <span>Size ({symbol})</span>
                </span>
                {estimatedNotional > 0 && (
                  <span className="cal-tabular" style={{ color: "#A3A3A3" }}>
                    ~{formatPrice(estimatedNotional)}
                  </span>
                )}
              </span>
              <input
                type="text"
                inputMode="decimal"
                className="cal-input cal-tabular"
                style={{ height: 34, fontSize: 12, padding: "0 10px" }}
                placeholder="0.00"
                value={sizeDraft}
                onChange={(e) => setSizeDraft(e.target.value)}
              />
            </label>
          </div>

          {/* TP / SL Inputs */}
          {tpSlOpen && (
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6 }}>
                <label style={{ display: "flex", flexDirection: "column", gap: 3, fontSize: 10, color: "#C4F564" }}>
                  <span>Take Profit</span>
                  <input
                    type="text"
                    inputMode="decimal"
                    className="cal-input cal-tabular"
                    style={{ height: 32, fontSize: 12, padding: "0 10px", borderColor: "rgba(196,245,100,0.3)" }}
                    placeholder="TP Price"
                    value={tpDraft}
                    onChange={(e) => setTpDraft(e.target.value)}
                  />
                </label>
                <label style={{ display: "flex", flexDirection: "column", gap: 3, fontSize: 10, color: "#FF766B" }}>
                  <span>Stop Loss</span>
                  <input
                    type="text"
                    inputMode="decimal"
                    className="cal-input cal-tabular"
                    style={{ height: 32, fontSize: 12, padding: "0 10px", borderColor: "rgba(255,118,107,0.3)" }}
                    placeholder="SL Price"
                    value={slDraft}
                    onChange={(e) => setSlDraft(e.target.value)}
                  />
                </label>
              </div>
              {rewardRiskRatio !== null && (
                <div className="cal-tabular" style={{ fontSize: 10, color: "#A3A3A3", textAlign: "right" }}>
                  Est. Reward / Risk: <strong style={{ color: "#C4F564" }}>{rewardRiskRatio.toFixed(2)}R</strong>
                </div>
              )}
            </div>
          )}

          {/* Hybrid Route Indicator + Hold Safety Toggle */}
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 6,
              padding: "5px 8px",
              borderRadius: 8,
              background: "#131313",
              border: `1px solid ${isPhoenixOption2 ? "rgba(196,245,100,0.3)" : "#222222"}`,
              fontSize: 10,
            }}
          >
            <button
              type="button"
              className="cal-btn-ghost"
              onClick={() => setWalletDrawerOpen(true)}
              title={phoenixRouteDecision.reason}
              style={{
                padding: 0,
                display: "inline-flex",
                alignItems: "center",
                gap: 4,
                fontSize: 10,
                fontWeight: 700,
                color: isPhoenixOption2 ? "#C4F564" : "#64D9E7",
              }}
            >
              {isPhoenixOption2 ? <Zap size={11} /> : <ShieldCheck size={11} />}
              {isPhoenixOption2 ? "1-Click Session Key" : "Wallet Signer (Option 1)"}
            </button>
            {isPhoenixOption2 ? (
              <label style={{ display: "inline-flex", alignItems: "center", gap: 4, color: "#8B8D89", cursor: "pointer" }}>
                <input
                  type="checkbox"
                  checked={holdGuardEnabled}
                  onChange={(e) => setHoldGuardEnabled(e.target.checked)}
                  style={{ accentColor: "#C4F564", margin: 0 }}
                />
                <span>Hold guard</span>
              </label>
            ) : (
              <button
                type="button"
                className="cal-btn-ghost"
                onClick={() => setWalletDrawerOpen(true)}
                style={{ fontSize: 10, padding: "1px 4px", color: "#A3A3A3" }}
              >
                {snapshot.pipWallet.configured && !snapshot.pipWallet.unlocked
                  ? "Unlock 1-Click"
                  : "Enable 1-Click →"}
              </button>
            )}
          </div>

          {/* Primary Hybrid Action CTA + Optional Stage-on-Tab Button */}
          <div style={{ display: "flex", gap: 6 }}>
            {isPhoenixOption2 && holdGuardEnabled ? (
              <button
                type="button"
                disabled={submitting}
                onPointerDown={(e) => {
                  if (e.button === 0) startHoldToExecute();
                }}
                onPointerUp={cancelHold}
                onPointerLeave={cancelHold}
                onPointerCancel={cancelHold}
                style={{
                  flex: 1,
                  position: "relative",
                  overflow: "hidden",
                  height: 38,
                  borderRadius: 999,
                  border: `1px solid ${accentSide}`,
                  background: "#151515",
                  color: "#F5F5F5",
                  fontWeight: 700,
                  fontSize: 12,
                  userSelect: "none",
                  cursor: submitting ? "wait" : "pointer",
                }}
              >
                <span
                  style={{
                    position: "absolute",
                    inset: 0,
                    width: `${Math.round(holdProgress * 100)}%`,
                    background: accentSide,
                    opacity: 0.35,
                    pointerEvents: "none",
                  }}
                />
                <span style={{ position: "relative" }}>
                  {submitting
                    ? "Signing 1-Click…"
                    : holdProgress > 0
                      ? "Keep holding…"
                      : `Hold: ${isLong ? "LONG" : "SHORT"} ${symbol}`}
                </span>
              </button>
            ) : (
              <button
                type="button"
                disabled={submitting}
                onClick={() => void triggerHybridPhoenixTrade()}
                style={{
                  flex: 1,
                  height: 38,
                  borderRadius: 999,
                  border: "none",
                  background: accentSide,
                  color: "#0A0A0A",
                  fontWeight: 700,
                  fontSize: 12,
                  cursor: submitting ? "wait" : "pointer",
                }}
              >
                {submitting
                  ? isPhoenixOption2
                    ? "Executing 1-Click…"
                    : "Awaiting Wallet Sign…"
                  : isPhoenixOption2
                    ? `⚡ ${isLong ? "LONG" : "SHORT"} ${symbol} (1-Click)`
                    : `${isLong ? "LONG" : "SHORT"} ${symbol} · Sign`}
              </button>
            )}
            <button
              type="button"
              disabled={submitting}
              onClick={() => void triggerStageOnTab()}
              title="Prefill this setup into phoenix.trade without signing immediately"
              style={{
                height: 38,
                padding: "0 11px",
                borderRadius: 999,
                border: "1px solid #2A2A2A",
                background: "#151515",
                color: "#D4D4D4",
                fontSize: 11,
                fontWeight: 600,
                flexShrink: 0,
              }}
            >
              Stage
            </button>
          </div>

          {/* Hybrid Execution Feedback */}
          {execError && (
            <div
              style={{
                padding: "6px 8px",
                borderRadius: 8,
                background: "rgba(255,118,107,0.1)",
                border: "1px solid #FF766B",
                color: "#FF766B",
                fontSize: 11,
              }}
            >
              {execError}
            </div>
          )}

          {execFeedback && (
            <div
              style={{
                padding: "6px 8px",
                borderRadius: 8,
                background: "#121212",
                border: `1px solid ${execFeedback.status === "submitted" ? "#C4F564" : "#F5B942"}`,
                fontSize: 11,
                display: "flex",
                flexDirection: "column",
                gap: 3,
              }}
            >
              <div
                style={{
                  color: execFeedback.status === "submitted" ? "#C4F564" : "#F5B942",
                  fontWeight: 600,
                }}
              >
                {execFeedback.message}
              </div>
              {execFeedback.signature && (
                <a
                  href={`https://solscan.io/tx/${encodeURIComponent(execFeedback.signature)}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  style={{ color: "#64D9E7", fontSize: 10 }}
                >
                  View on Solscan ({execFeedback.signature.slice(0, 8)}…)
                </a>
              )}
            </div>
          )}

          {/* Stage-on-Tab Feedback */}
          {feedback && (
            <div
              style={{
                padding: "6px 8px",
                borderRadius: 8,
                background: "#121212",
                border: `1px solid ${feedback.submitted ? "#C4F564" : "#2A2A2A"}`,
                fontSize: 11,
                color: "#D4D4D4",
                display: "flex",
                flexDirection: "column",
                gap: 3,
              }}
            >
              {feedback.submitNote && (
                <div style={{ color: feedback.submitted ? "#C4F564" : "#F5B942", fontWeight: 600 }}>
                  {feedback.submitNote}
                </div>
              )}
              {feedback.appliedFields.length > 0 && (
                <div>Applied: {feedback.appliedFields.join(" · ")}</div>
              )}
              {feedback.missingFields.length > 0 && (
                <div style={{ color: "#8B8D89", fontSize: 10 }}>
                  Missing: {feedback.missingFields.join(", ")}
                </div>
              )}
            </div>
          )}
        </div>
          </>
        )}

        {/* 6. Compact Room Positions & Quick Reactions (when in a Calovan Room) */}
        {room && (
          <div
            className="cal-card"
            style={{
              padding: "8px 10px",
              background: "#0B0B0B",
              borderColor: "#1C1C1C",
              display: "flex",
              flexDirection: "column",
              gap: 6,
            }}
          >
            {roomMatchesSymbol && room.positions.length > 0 && (
              <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                <div style={{ fontSize: 10, color: "#737373", fontWeight: 600 }}>
                  ROOM POSITIONS ({room.positions.length})
                </div>
                {room.positions.slice(0, 3).map((pos) => {
                  const owner = room.participants.find((p) => p.id === pos.participantId);
                  const roe =
                    markPrice > 0
                      ? computePositionRoePercent(pos, markPrice)
                      : pos.roePercent ?? null;
                  return (
                    <div
                      key={pos.id}
                      className="cal-tabular"
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        fontSize: 11,
                      }}
                    >
                      <span>
                        <strong>{pos.isSelf ? "You" : roomParticipantDisplayLabel(owner, pos.participantId)}</strong>{" "}
                        <span style={{ color: pos.isLong ? "#C4F564" : "#FF766B" }}>
                          {pos.isLong ? "L" : "S"} {pos.leverage}x
                        </span>{" "}
                        <span style={{ color: "#8B8D89" }}>@ {formatPrice(pos.entryPrice)}</span>
                      </span>
                      {roe !== null && (
                        <strong style={{ color: roe >= 0 ? "#C4F564" : "#FF766B" }}>
                          {formatSignedPercent(roe)}
                        </strong>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            <div style={{ display: "flex", gap: 5, flexWrap: "wrap" }}>
              {ROOM_REACTIONS.map((r) => (
                <button
                  key={r.kind}
                  type="button"
                  className="cal-pill-btn cal-btn-outline"
                  style={{ height: 24, padding: "0 9px", fontSize: 10, fontWeight: 500 }}
                  onClick={() => void onSendMessage({ type: "SEND_REACTION", kind: r.kind })}
                >
                  {r.label}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
