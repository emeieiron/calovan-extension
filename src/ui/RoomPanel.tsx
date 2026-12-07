import React, { useEffect, useMemo, useState } from "react";
import {
  ArrowDownRight,
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronUp,
  Clock,
  Copy,
  Crosshair,
  Link2,
  Lock,
  Mic,
  MicOff,
  Minus,
  Pin,
  Radio,
  Trash2,
  TrendingDown,
  TrendingUp,
  UserMinus,
  VolumeX,
  Zap,
} from "lucide-react";
import type { TvQuickToolAction } from "../content/tradingViewBridge";
import type { OrderPrefillRequest, UiToBackgroundMessage } from "../shared/extensionMessages";
import {
  formatPrice,
  formatSignedPercent,
  formatVenueLabel,
  roomParticipantDisplayLabel,
} from "../shared/identicon";
import { buildRoom5mTally } from "../shared/room5mSocial";
import { formatRoomInviteUrl, parseRoomInvite } from "../shared/roomInvite";
import {
  computePositionRoePercent,
  normalizeBaseSymbol,
  shouldCloseRoomOnLeave,
} from "../shared/roomReducer";
import {
  ROOM_REACTIONS,
  type ChartTimeframe,
  type ExtensionStateSnapshot,
  type PhoenixCandle,
  type SyncedChartDrawing,
} from "../shared/roomTypes";
import type { Jupiter5mRound } from "../venues/jupiter/jupiterPredictionApi";
import { AssetIcon } from "./AssetIcon";
import { GlassSwitch } from "./liquidGlass/components";
import { RoomAvatar, RoomAvatarStack } from "./RoomAvatar";
import { RoomMiniChart } from "./RoomMiniChart";

export interface RoomMirrorRequest {
  symbol: string;
  isLong: boolean;
  leverage?: number;
}

export interface RoomPredictRequest {
  symbol: string;
  isUp: boolean;
}

interface RoomPanelProps {
  snapshot: ExtensionStateSnapshot;
  currentMarketSymbol: string;
  jupiterRounds?: Jupiter5mRound[];
  candles?: PhoenixCandle[];
  loadingCandles?: boolean;
  markPrice?: number;
  change24h?: number | null;
  chartTimeframe?: ChartTimeframe;
  onChangeTimeframe?: (tf: ChartTimeframe) => void;
  onSendMessage: (msg: UiToBackgroundMessage) => Promise<void> | void;
  onMirrorIntent?: (req: RoomMirrorRequest) => void;
  onOpenPredict?: (req: RoomPredictRequest) => void;
  onPinRoomFollow?: () => void;
  pipOpen?: boolean;
  onApplySetup?: (prefill: OrderPrefillRequest) => void;
  tvConnected?: boolean;
  laserEnabled?: boolean;
  onToggleLaser?: () => void;
  onQuickTool?: (action: TvQuickToolAction) => void;
}

/**
 * Idea 1 ("Calovan Mobile 1:1") streamlined Room tab:
 * Strictly actionable multiplayer (voice, invite copy, shared setups -> Mirror via Intent,
 * live positions, reactions, and compact participant roster). All plumbing & preferences
 * live cleanly inside `SettingsSheet`.
 */
export const RoomPanel: React.FC<RoomPanelProps> = ({
  snapshot,
  currentMarketSymbol,
  jupiterRounds = [],
  candles = [],
  loadingCandles = false,
  markPrice = 0,
  change24h = null,
  chartTimeframe = "FIVE_MINUTES",
  onChangeTimeframe,
  onSendMessage,
  onMirrorIntent,
  onOpenPredict,
  onPinRoomFollow,
  pipOpen = false,
  onApplySetup,
  tvConnected = false,
  laserEnabled = false,
  onToggleLaser,
  onQuickTool,
}) => {
  const { room, busy, error, voice, preferences, markPrices } = snapshot;
  const [inviteInput, setInviteInput] = useState("");
  const [copiedMode, setCopiedMode] = useState<"url" | "code" | null>(null);
  const [closingMode, setClosingMode] = useState<"leave" | "end" | null>(null);
  const [rosterOpen, setRosterOpen] = useState(false);
  const [nowSec, setNowSec] = useState(() => Math.floor(Date.now() / 1000));

  useEffect(() => {
    setClosingMode(null);
    setRosterOpen(false);
  }, [room?.roomId]);

  const activeRoom5mRound = useMemo(() => {
    if (!room || jupiterRounds.length === 0) return null;
    const target = normalizeBaseSymbol(room.marketSymbol);
    return jupiterRounds.find((r) => normalizeBaseSymbol(r.symbol) === target) ?? null;
  }, [room, jupiterRounds]);

  useEffect(() => {
    if (!activeRoom5mRound) return;
    const id = window.setInterval(() => setNowSec(Math.floor(Date.now() / 1000)), 1_000);
    return () => window.clearInterval(id);
  }, [activeRoom5mRound]);

  const room5mTally = useMemo(
    () => buildRoom5mTally(room?.tradeCallouts ?? [], activeRoom5mRound),
    [room?.tradeCallouts, activeRoom5mRound],
  );

  const parsedInvite = useMemo(() => parseRoomInvite(inviteInput), [inviteInput]);
  const marketLabel = currentMarketSymbol || room?.marketSymbol || "SOL";

  const copyText = async (text: string, mode: "url" | "code") => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedMode(mode);
      setTimeout(() => setCopiedMode(null), 1_600);
    } catch {}
  };

  const handleMirrorOrApply = (req: RoomMirrorRequest, prefill?: OrderPrefillRequest) => {
    if (onMirrorIntent) {
      onMirrorIntent(req);
      return;
    }
    if (prefill) {
      if (onApplySetup) onApplySetup(prefill);
      else void onSendMessage({ type: "APPLY_SETUP_TO_TAB", prefill });
    }
  };

  const setups = useMemo(
    () =>
      (room?.drawings ?? []).filter(
        (d): d is Extract<SyncedChartDrawing, { type: "position_setup" }> =>
          d.type === "position_setup",
      ),
    [room?.drawings],
  );

  // --- NOT IN ROOM: CLEAN COMPACT LOBBY ---
  if (!room) {
    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        {error && (
          <div
            style={{
              padding: "9px 11px",
              borderRadius: 12,
              border: "1px solid rgba(255,118,107,0.48)",
              background: "rgba(255,118,107,0.1)",
              color: "#FF766B",
              fontSize: 12,
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              gap: 8,
            }}
          >
            <span>{error}</span>
            <button
              type="button"
              className="cal-btn-ghost"
              style={{ padding: "0 4px", color: "#FF766B" }}
              onClick={() => void onSendMessage({ type: "CLEAR_ERROR" })}
            >
              ×
            </button>
          </div>
        )}

        <div
          className="cal-lg-card"
          style={{ padding: 14, display: "flex", flexDirection: "column", gap: 12 }}
        >
          <div>
            <div style={{ fontSize: 15, fontWeight: 700, letterSpacing: "-0.02em" }}>
              Trade {marketLabel} live
            </div>
            <div style={{ fontSize: 12, color: "#8B93A1", marginTop: 2 }}>
              Synced chart setups, live positions &amp; voice with mobile and desktop traders.
            </div>
          </div>

          <button
            type="button"
            className="cal-pill-btn cal-btn-primary"
            style={{ width: "100%", height: 42 }}
            disabled={busy}
            onClick={() =>
              void onSendMessage({
                type: "START_ROOM",
                marketId: marketLabel,
                marketSymbol: marketLabel,
                venueId: "phoenix",
                timeframe: "FIVE_MINUTES",
              })
            }
          >
            <Radio size={15} />
            {busy ? (
              "Starting room…"
            ) : (
              <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                <span>Start</span>
                <AssetIcon symbol={marketLabel} size={18} framed />
                <span>{marketLabel} room</span>
              </span>
            )}
          </button>

          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <div style={{ flex: 1, height: 1, background: "rgba(255,255,255,0.08)" }} />
            <span style={{ fontSize: 11, color: "#7C8594" }}>or join</span>
            <div style={{ flex: 1, height: 1, background: "rgba(255,255,255,0.08)" }} />
          </div>

          <div style={{ display: "flex", gap: 6 }}>
            <input
              type="text"
              className="cal-input"
              style={{ flex: 1, height: 38 }}
              value={inviteInput}
              placeholder="Room code or invite link"
              disabled={busy}
              onChange={(e) => {
                setInviteInput(e.target.value);
                if (error) void onSendMessage({ type: "CLEAR_ERROR" });
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" && parsedInvite && !busy) {
                  void onSendMessage({
                    type: "JOIN_ROOM",
                    rawInvite: inviteInput,
                    venueId: "phoenix",
                  });
                }
              }}
            />
            <button
              type="button"
              className="cal-pill-btn cal-btn-outline"
              style={{ height: 38, padding: "0 16px", flexShrink: 0 }}
              disabled={!parsedInvite || busy}
              onClick={() =>
                void onSendMessage({
                  type: "JOIN_ROOM",
                  rawInvite: inviteInput,
                  venueId: "phoenix",
                })
              }
            >
              {busy ? "…" : "Join"}
            </button>
          </div>
        </div>
      </div>
    );
  }

  // --- CONNECTED ROOM VIEW (ACTIONABLE MULTIPLAYER ONLY) ---
  const inviteUrl = formatRoomInviteUrl(room.roomId, preferences.roomBaseUrl, "phoenix");
  const count = Math.max(1, room.participants.length);
  const soloTrader = shouldCloseRoomOnLeave(room);
  const isPresenter = room.presenterId === room.participantId;
  const presenter = room.participants.find((p) => p.id === room.presenterId);
  const activeSpeaker = room.participants.find((p) => p.id === voice.activeSpeakerId);
  const currentMark = markPrice || markPrices[room.marketSymbol.toUpperCase()] || 0;
  const onDifferentMarket =
    Boolean(currentMarketSymbol) &&
    currentMarketSymbol.toUpperCase() !== room.marketSymbol.toUpperCase();

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 11 }}>
      {/* Voice Warning */}
      {voice.error && (
        <div
          style={{
            padding: "8px 10px",
            borderRadius: 12,
            border: "1px solid rgba(245,185,66,0.45)",
            background: "rgba(245,185,66,0.08)",
            color: "#F5B942",
            fontSize: 11,
          }}
        >
          {voice.error}
        </div>
      )}

      {/* 1. Compact Room Identity + Voice Bar */}
      <div
        className="cal-lg-card"
        style={{
          padding: "11px 13px",
          display: "flex",
          flexDirection: "column",
          gap: 9,
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 10,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
            <AssetIcon symbol={room.marketSymbol} size={20} />
            <div style={{ minWidth: 0 }}>
              <div
                style={{
                  fontSize: 10,
                  fontWeight: 700,
                  letterSpacing: "0.06em",
                  color: "#8B93A1",
                  display: "flex",
                  alignItems: "center",
                  gap: 5,
                }}
              >
                <span>{room.marketSymbol} ROOM</span>
                {room.locked && <Lock size={9} color="#F5B942" />}
              </div>
              <div
                className="cal-tabular"
                style={{
                  fontSize: 18,
                  fontWeight: 800,
                  letterSpacing: "0.08em",
                  lineHeight: 1.15,
                }}
              >
                {room.roomId}
              </div>
            </div>
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
            <button
              type="button"
              className="cal-lg-icon-btn"
              title={copiedMode === "code" ? "Code copied" : "Copy room code"}
              onClick={() => void copyText(room.roomId, "code")}
              style={{ color: copiedMode === "code" ? "#C4F564" : undefined }}
            >
              {copiedMode === "code" ? <Check size={13} /> : <Copy size={13} />}
            </button>
            <button
              type="button"
              className="cal-lg-icon-btn"
              title={copiedMode === "url" ? "Link copied" : "Copy invite link"}
              onClick={() => void copyText(inviteUrl, "url")}
              style={{ color: copiedMode === "url" ? "#C4F564" : undefined }}
            >
              {copiedMode === "url" ? <Check size={13} /> : <Link2 size={13} />}
            </button>
            <button
              type="button"
              title={voice.micMuted ? "Unmute room voice" : "Mute room voice"}
              onClick={() => void onSendMessage({ type: "TOGGLE_MIC" })}
              className={voice.micMuted ? "cal-pill-btn cal-btn-outline" : "cal-pill-btn cal-btn-primary"}
              style={{ height: 30, padding: "0 11px", fontSize: 12 }}
            >
              {voice.micMuted ? <MicOff size={13} /> : <Mic size={13} />}
              <span>{voice.micMuted ? "Muted" : "Live"}</span>
            </button>
          </div>
        </div>

        {/* Path B: 1-Click True OS-Level Always-On-Top Follow Strip */}
        {onPinRoomFollow && (
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
              paddingTop: 8,
              borderTop: "1px solid rgba(255, 255, 255, 0.08)",
              fontSize: 11,
            }}
          >
            <span style={{ color: "#8B93A1" }}>
              {pipOpen ? "Floating mini-bar pinned on top" : "Float mini-bar across tabs & apps"}
            </span>
            <button
              type="button"
              className={`cal-lg-chip ${pipOpen ? "cal-lg-chip--lime" : "cal-lg-chip--cyan"}`}
              style={{ height: 24, padding: "0 9px", fontSize: 10 }}
              onClick={onPinRoomFollow}
            >
              <Pin size={10} />
              <span>{pipOpen ? "Pinned" : "Pin Follow"}</span>
            </button>
          </div>
        )}
      </div>

      {/* Market mismatch jump CTA */}
      {onDifferentMarket && (
        <button
          type="button"
          className="cal-pill-btn cal-btn-primary"
          style={{ width: "100%", height: 34, fontSize: 12 }}
          onClick={() => void onSendMessage({ type: "FOLLOW_HOST_MARKET" })}
        >
          <span>Jump to</span>
          <AssetIcon symbol={room.marketSymbol} size={17} framed />
          <span>{room.marketSymbol} on Phoenix</span>
        </button>
      )}

      {/* Compact Live Collaborative Chart (Synced Candles + Calovan Mobile Drawing Tools) */}
      <RoomMiniChart
        room={room}
        candles={candles}
        loadingCandles={loadingCandles}
        markPrice={currentMark}
        change24h={change24h}
        timeframe={chartTimeframe}
        onChangeTimeframe={(tf) => {
          onChangeTimeframe?.(tf);
          if (isPresenter) {
            void onSendMessage({
              type: "SEND_ROOM_COMMAND",
              command: {
                type: "sync_viewport",
                viewport: { ...room.viewport, timeframe: tf, updatedAtMs: Date.now() },
              },
            });
          }
        }}
        onSendMessage={onSendMessage}
      />

      {/* Social 5-Minute Prediction Round (subtle, auto-hidden when asset has no 5m round) */}
      {activeRoom5mRound && onOpenPredict && (() => {
        const rem = Math.max(0, activeRoom5mRound.closeTimeSec - nowSec);
        const mins = String(Math.floor(rem / 60)).padStart(2, "0");
        const secs = String(rem % 60).padStart(2, "0");
        const upCents = Math.round(activeRoom5mRound.upPriceUsd * 100);
        const dnCents = Math.round(activeRoom5mRound.downPriceUsd * 100);
        const latest = room5mTally.latestPick;
        const latestOwner = latest
          ? room.participants.find((p) => p.id === latest.participantId)
          : undefined;
        const hasPicks = room5mTally.picks.length > 0;

        return (
          <div
            className="cal-lg-card"
            style={{
              padding: "10px 12px",
              display: "flex",
              flexDirection: "column",
              gap: 8,
            }}
          >
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
              <span
                style={{
                  fontSize: 10,
                  fontWeight: 700,
                  letterSpacing: "0.06em",
                  color: "#64D9E7",
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 4,
                }}
              >
                <Zap size={10} />
                5M ROUND · {activeRoom5mRound.symbol}
              </span>
              <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                {hasPicks && (
                  <span className="cal-tabular" style={{ fontSize: 10, fontWeight: 700, color: "#A5AEBB" }}>
                    <span style={{ color: "#C4F564" }}>{room5mTally.upCount} UP</span>
                    {" · "}
                    <span style={{ color: "#FF766B" }}>{room5mTally.downCount} DN</span>
                  </span>
                )}
                <span
                  className="cal-tabular"
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 3,
                    fontSize: 10,
                    fontWeight: 700,
                    color: rem <= 45 ? "#FF766B" : "#64D9E7",
                  }}
                >
                  <Clock size={10} />
                  {mins}:{secs}
                </span>
              </div>
            </div>

            {latest ? (
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 7, minWidth: 0, fontSize: 11 }}>
                  <RoomAvatar seed={latest.avatarSeed} size={20} />
                  <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", color: "#D6DCE6" }}>
                    <strong>{roomParticipantDisplayLabel(latestOwner, latest.participantId)}</strong>{" "}
                    <strong style={{ color: latest.isUp ? "#C4F564" : "#FF766B" }}>
                      {latest.isUp ? "UP" : "DOWN"}
                    </strong>
                    {latest.entryOddsUsd ? ` @ ${Math.round(latest.entryOddsUsd * 100)}¢` : ""}
                  </span>
                </div>
                <div style={{ display: "flex", gap: 5, flexShrink: 0 }}>
                  <button
                    type="button"
                    className={`cal-lg-chip ${latest.isUp ? "cal-lg-chip--lime" : ""}`}
                    style={{
                      height: 25,
                      padding: "0 9px",
                      fontSize: 10,
                      ...(!latest.isUp
                        ? { color: "#FF766B", borderColor: "rgba(255,118,107,0.4)" }
                        : {}),
                    }}
                    onClick={() =>
                      onOpenPredict({ symbol: activeRoom5mRound.symbol, isUp: latest.isUp })
                    }
                  >
                    Tail
                  </button>
                  <button
                    type="button"
                    className="cal-lg-chip"
                    style={{ height: 25, padding: "0 9px", fontSize: 10, color: "#A5AEBB" }}
                    onClick={() =>
                      onOpenPredict({ symbol: activeRoom5mRound.symbol, isUp: !latest.isUp })
                    }
                  >
                    Fade
                  </button>
                </div>
              </div>
            ) : (
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6 }}>
                <button
                  type="button"
                  className="cal-lg-chip cal-lg-chip--lime cal-tabular"
                  style={{ height: 30, fontSize: 11 }}
                  onClick={() => onOpenPredict({ symbol: activeRoom5mRound.symbol, isUp: true })}
                >
                  <ArrowUpRight size={13} />
                  <span>UP {upCents > 0 ? `${upCents}¢` : ""}</span>
                </button>
                <button
                  type="button"
                  className="cal-lg-chip cal-tabular"
                  style={{
                    height: 30,
                    fontSize: 11,
                    color: "#FF766B",
                    borderColor: "rgba(255,118,107,0.36)",
                    background: "rgba(255,118,107,0.09)",
                  }}
                  onClick={() => onOpenPredict({ symbol: activeRoom5mRound.symbol, isUp: false })}
                >
                  <ArrowDownRight size={13} />
                  <span>DOWN {dnCents > 0 ? `${dnCents}¢` : ""}</span>
                </button>
              </div>
            )}
          </div>
        );
      })()}

      {/* 2. Shared Setups -> 1-Tap Mirror via Intent */}
      {setups.length > 0 && (
        <div className="cal-lg-card" style={{ padding: "11px 13px", display: "flex", flexDirection: "column", gap: 9 }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
            <span style={{ fontSize: 10, fontWeight: 700, letterSpacing: "0.07em", color: "#8B93A1" }}>
              SHARED SETUPS ({setups.length})
            </span>
          </div>
          {setups.map((setup) => {
            const isLong = setup.targetPrice >= setup.entryPrice;
            const risk = Math.abs(setup.entryPrice - setup.stopPrice);
            const reward = Math.abs(setup.targetPrice - setup.entryPrice);
            const rr = risk > 1e-9 ? (reward / risk).toFixed(1) : "—";
            const prefill: OrderPrefillRequest = {
              marketId: room.marketSymbol,
              isLong,
              entryPrice: setup.entryPrice,
              targetPrice: setup.targetPrice,
              stopPrice: setup.stopPrice,
            };
            return (
              <div
                key={setup.id}
                style={{
                  padding: "9px 10px",
                  borderRadius: 13,
                  background: "rgba(0, 0, 0, 0.3)",
                  border: "1px solid rgba(255, 255, 255, 0.08)",
                  display: "flex",
                  flexDirection: "column",
                  gap: 7,
                }}
              >
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                  <span
                    style={{
                      fontSize: 13,
                      fontWeight: 700,
                      color: isLong ? "#C4F564" : "#FF766B",
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 5,
                    }}
                  >
                    <AssetIcon symbol={room.marketSymbol} size={14} />
                    <span>
                      {isLong ? "LONG" : "SHORT"} {room.marketSymbol}
                    </span>
                  </span>
                  <span className="cal-lg-chip cal-lg-chip--lime cal-tabular" style={{ padding: "2px 8px", fontSize: 10 }}>
                    {rr}R
                  </span>
                </div>
                <div
                  className="cal-tabular"
                  style={{ display: "flex", justifyContent: "space-between", fontSize: 11, color: "#A5AEBB" }}
                >
                  <span>Entry {formatPrice(setup.entryPrice)}</span>
                  <span style={{ color: "#C4F564" }}>TP {formatPrice(setup.targetPrice)}</span>
                  <span style={{ color: "#FF766B" }}>SL {formatPrice(setup.stopPrice)}</span>
                </div>
                <div style={{ display: "flex", gap: 6 }}>
                  <button
                    type="button"
                    className="cal-pill-btn cal-btn-primary"
                    style={{ flex: 1, height: 32, fontSize: 12 }}
                    onClick={() =>
                      handleMirrorOrApply(
                        { symbol: room.marketSymbol, isLong },
                        prefill,
                      )
                    }
                  >
                    {onMirrorIntent ? "Mirror via Intent" : "Use setup on Phoenix"}
                  </button>
                  {onMirrorIntent && onApplySetup && (
                    <button
                      type="button"
                      className="cal-lg-chip"
                      title="Prefill into phoenix.trade order form"
                      onClick={() => onApplySetup(prefill)}
                    >
                      Apply
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* 3. Live Positions */}
      {room.positions.length > 0 && (
        <div className="cal-lg-card" style={{ padding: "11px 13px", display: "flex", flexDirection: "column", gap: 9 }}>
          <div style={{ fontSize: 10, fontWeight: 700, letterSpacing: "0.07em", color: "#8B93A1" }}>
            LIVE POSITIONS ({room.positions.length})
          </div>
          {room.positions.map((pos, idx) => {
            const owner = room.participants.find((p) => p.id === pos.participantId);
            const liveRoe =
              currentMark > 0
                ? computePositionRoePercent(pos, currentMark)
                : pos.roePercent ?? null;
            return (
              <React.Fragment key={pos.id}>
                {idx > 0 && (
                  <div style={{ height: 1, background: "rgba(255, 255, 255, 0.07)" }} />
                )}
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                    fontSize: 12,
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                    <RoomAvatar
                      seed={pos.avatarSeed}
                      size={24}
                      speaking={voice.activeSpeakerId === pos.participantId}
                    />
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontWeight: 600, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                        {roomParticipantDisplayLabel(owner, pos.participantId)}
                      </div>
                      <div className="cal-tabular" style={{ fontSize: 11, color: "#8B93A1" }}>
                        <span style={{ color: pos.isLong ? "#C4F564" : "#FF766B", fontWeight: 700 }}>
                          {pos.isLong ? "LONG" : "SHORT"} {pos.leverage}×
                        </span>{" "}
                        @ {formatPrice(pos.entryPrice)}
                      </div>
                    </div>
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: 7, flexShrink: 0 }}>
                    {liveRoe !== null && (
                      <span
                        className="cal-tabular"
                        style={{
                          fontWeight: 700,
                          color: liveRoe >= 0 ? "#C4F564" : "#FF766B",
                        }}
                      >
                        {formatSignedPercent(liveRoe)}
                      </span>
                    )}
                    {!pos.isSelf && (
                      <button
                        type="button"
                        className="cal-lg-chip"
                        style={{ padding: "3px 9px", fontSize: 11 }}
                        onClick={() =>
                          handleMirrorOrApply(
                            {
                              symbol: room.marketSymbol,
                              isLong: pos.isLong,
                              leverage: pos.leverage,
                            },
                            {
                              marketId: room.marketSymbol,
                              isLong: pos.isLong,
                              entryPrice: pos.entryPrice,
                              leverage: pos.leverage,
                            },
                          )
                        }
                      >
                        Mirror
                      </button>
                    )}
                  </div>
                </div>
              </React.Fragment>
            );
          })}
        </div>
      )}

      {/* 4. Compact Chart Quick Tools (only when attached to Phoenix TradingView) */}
      {onQuickTool && (!room.hostOnlyDraw || room.isHost) && !onDifferentMarket && (
        <div
          className="cal-lg-card"
          style={{
            padding: "8px 10px",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 6,
            flexWrap: "wrap",
          }}
        >
          <div style={{ display: "flex", gap: 5, flexWrap: "wrap" }}>
            <button
              type="button"
              className="cal-lg-chip cal-lg-chip--lime"
              disabled={!tvConnected}
              onClick={() => onQuickTool({ action: "drop_long" })}
            >
              <TrendingUp size={11} />
              +Long
            </button>
            <button
              type="button"
              className="cal-lg-chip"
              style={{ color: "#FF766B", borderColor: "rgba(255,118,107,0.34)" }}
              disabled={!tvConnected}
              onClick={() => onQuickTool({ action: "drop_short" })}
            >
              <TrendingDown size={11} />
              +Short
            </button>
            <button
              type="button"
              className="cal-lg-chip cal-lg-chip--cyan"
              disabled={!tvConnected}
              onClick={() => onQuickTool({ action: "drop_level" })}
            >
              <Minus size={11} />
              +Level
            </button>
            {onToggleLaser && (
              <button
                type="button"
                className={`cal-lg-chip ${laserEnabled ? "cal-lg-chip--lime" : ""}`}
                disabled={!tvConnected}
                onClick={onToggleLaser}
              >
                <Crosshair size={11} />
                Laser
              </button>
            )}
          </div>
          <span className="cal-tabular" style={{ fontSize: 10, color: "#7C8594" }}>
            {room.drawings.length} synced
          </span>
        </div>
      )}

      {/* 5. Compact Presenter Strip (only when multi-user or someone else presents) */}
      {!isPresenter && (
        <div
          className="cal-lg-card"
          style={{
            padding: "8px 11px",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
            fontSize: 11,
          }}
        >
          <span style={{ color: "#A5AEBB", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            <strong style={{ color: "#F5F7FA" }}>
              {roomParticipantDisplayLabel(presenter, room.presenterId)}
            </strong>{" "}
            presenting
          </span>
          <div style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
            <button
              type="button"
              className={`cal-lg-chip ${room.followingPresenter ? "cal-lg-chip--cyan" : ""}`}
              style={{ padding: "2px 8px", fontSize: 10 }}
              onClick={() =>
                void onSendMessage({
                  type: "SET_FOLLOW_PRESENTER",
                  following: !room.followingPresenter,
                })
              }
            >
              {room.followingPresenter ? "Syncing" : "Follow"}
            </button>
            {(!room.hostOnlyDraw || room.isHost) && (
              <button
                type="button"
                className="cal-lg-chip cal-lg-chip--lime"
                style={{ padding: "2px 8px", fontSize: 10 }}
                onClick={() =>
                  void onSendMessage({
                    type: "SEND_ROOM_COMMAND",
                    command: { type: "set_presenter", participantId: room.participantId },
                  })
                }
              >
                Present
              </button>
            )}
          </div>
        </div>
      )}

      {/* 6. Compact Reactions Strip */}
      <div style={{ display: "flex", gap: 5, flexWrap: "wrap" }}>
        {ROOM_REACTIONS.map((r) => (
          <button
            key={r.kind}
            type="button"
            className="cal-lg-chip"
            style={{ padding: "4px 10px", fontSize: 11 }}
            onClick={() => void onSendMessage({ type: "SEND_REACTION", kind: r.kind })}
          >
            {r.label}
          </button>
        ))}
      </div>

      {/* 7. Compact Participants + Leave Footer (Expandable Roster & Host Controls) */}
      <div style={{ display: "flex", flexDirection: "column", gap: 8, paddingTop: 2 }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
          <button
            type="button"
            className="cal-btn-ghost"
            onClick={() => setRosterOpen((v) => !v)}
            style={{
              padding: "3px 6px 3px 0",
              display: "inline-flex",
              alignItems: "center",
              gap: 8,
              minWidth: 0,
            }}
          >
            <RoomAvatarStack
              participants={room.participants}
              activeSpeakerId={voice.activeSpeakerId}
              size={24}
            />
            <span
              style={{
                fontSize: 12,
                color: "#A5AEBB",
                whiteSpace: "nowrap",
                overflow: "hidden",
                textOverflow: "ellipsis",
              }}
            >
              {count} {count === 1 ? "trader" : "traders"}
              {activeSpeaker
                ? ` · ${roomParticipantDisplayLabel(activeSpeaker, activeSpeaker.id)} speaking`
                : ""}
            </span>
            {rosterOpen ? <ChevronUp size={13} color="#7C8594" /> : <ChevronDown size={13} color="#7C8594" />}
          </button>

          <button
            type="button"
            className="cal-lg-chip"
            disabled={closingMode !== null}
            title={
              soloTrader
                ? "You're the only trader here — closes the room"
                : "Leave this room"
            }
            style={{ color: "#FF766B", borderColor: "rgba(255,118,107,0.34)", padding: "5px 12px" }}
            onClick={() => {
              if (closingMode !== null) return;
              if (soloTrader) {
                setClosingMode("end");
                void Promise.resolve(onSendMessage({ type: "END_ROOM" })).finally(() => {
                  setClosingMode(null);
                });
              } else {
                setClosingMode("leave");
                void Promise.resolve(onSendMessage({ type: "LEAVE_ROOM" })).finally(() => {
                  setClosingMode(null);
                });
              }
            }}
          >
            {closingMode === "end"
              ? "Closing…"
              : closingMode === "leave"
                ? "…"
                : soloTrader
                  ? "Close room"
                  : "Leave"}
          </button>
        </div>

        {rosterOpen && (
          <div className="cal-lg-card" style={{ padding: 11, display: "flex", flexDirection: "column", gap: 9 }}>
            {room.participants.map((p) => {
              const isSelf = p.id === room.participantId;
              const isMemberHost = p.id === room.ownerId || p.role === "owner";
              const speaking = voice.activeSpeakerId === p.id;
              const unmuted = voice.unmutedParticipantIds.includes(p.id);
              const tags = [
                isSelf ? "You" : null,
                isMemberHost ? "Host" : null,
                p.venue ? formatVenueLabel(p.venue) : null,
              ]
                .filter(Boolean)
                .join(" · ");

              return (
                <div
                  key={p.id}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                    fontSize: 12,
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                    <RoomAvatar seed={p.avatarSeed} size={22} speaking={speaking} />
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontWeight: 600, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                        {roomParticipantDisplayLabel(p, p.id)}
                      </div>
                      {tags && <div style={{ fontSize: 10, color: "#7C8594" }}>{tags}</div>}
                    </div>
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: 4, flexShrink: 0 }}>
                    <span style={{ color: unmuted ? "#C4F564" : "#7C8594", display: "inline-flex" }}>
                      {unmuted ? <Mic size={13} /> : <MicOff size={13} />}
                    </span>
                    {room.isHost && !isSelf && (
                      <>
                        <button
                          type="button"
                          className="cal-btn-ghost"
                          title="Mute participant"
                          onClick={() =>
                            void onSendMessage({
                              type: "SEND_ROOM_COMMAND",
                              command: { type: "mute_participant", participantId: p.id },
                            })
                          }
                        >
                          <VolumeX size={13} />
                        </button>
                        <button
                          type="button"
                          className="cal-btn-ghost"
                          title="Remove from room"
                          style={{ color: "#FF766B" }}
                          onClick={() =>
                            void onSendMessage({
                              type: "SEND_ROOM_COMMAND",
                              command: { type: "kick_participant", participantId: p.id },
                            })
                          }
                        >
                          <UserMinus size={13} />
                        </button>
                      </>
                    )}
                  </div>
                </div>
              );
            })}

            {room.isHost && (
              <div
                style={{
                  display: "flex",
                  flexDirection: "column",
                  gap: 8,
                  paddingTop: 8,
                  borderTop: "1px solid rgba(255,255,255,0.08)",
                }}
              >
                <GlassSwitch
                  label="Host-only drawing"
                  checked={room.hostOnlyDraw}
                  onChange={(v) =>
                    void onSendMessage({
                      type: "SEND_ROOM_COMMAND",
                      command: { type: "set_settings", hostOnlyDraw: v },
                    })
                  }
                />
                <GlassSwitch
                  label="Lock room"
                  checked={room.locked}
                  onChange={(v) =>
                    void onSendMessage({
                      type: "SEND_ROOM_COMMAND",
                      command: { type: "set_settings", locked: v },
                    })
                  }
                />
                {(room.drawings.length > 0 || !soloTrader) && (
                  <div style={{ display: "flex", gap: 6 }}>
                    {room.drawings.length > 0 && (
                      <button
                        type="button"
                        className="cal-pill-btn cal-btn-outline"
                        style={{ flex: 1, height: 32, fontSize: 11 }}
                        onClick={() =>
                          void onSendMessage({
                            type: "SEND_ROOM_COMMAND",
                            command: { type: "clear_drawings" },
                          })
                        }
                      >
                        <Trash2 size={12} />
                        Clear chart
                      </button>
                    )}
                    {!soloTrader && (
                      <button
                        type="button"
                        className="cal-pill-btn cal-btn-danger"
                        style={{ flex: 1, height: 32, fontSize: 11 }}
                        disabled={closingMode !== null}
                        onClick={() => {
                          if (closingMode !== null) return;
                          setClosingMode("end");
                          void Promise.resolve(onSendMessage({ type: "END_ROOM" })).finally(() => {
                            setClosingMode(null);
                          });
                        }}
                      >
                        <Lock size={12} />
                        {closingMode === "end" ? "Ending…" : "End room"}
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
