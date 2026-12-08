import React, { useEffect, useMemo, useState } from "react";
import {
  Check,
  ChevronDown,
  Copy,
  Lock,
  Mic,
  MicOff,
  Trash2,
  UserMinus,
  VolumeX,
} from "lucide-react";
import { CALOVAN_ROOM_BASE_URL } from "../shared/endpoints";
import type { OrderPrefillRequest, UiToBackgroundMessage } from "../shared/extensionMessages";
import {
  formatPrice,
  formatSignedPercent,
  formatVenueLabel,
  roomParticipantDisplayLabel,
} from "../shared/identicon";
import { formatRoomInviteUrl, parseRoomInvite } from "../shared/roomInvite";
import { computePositionRoePercent, shouldCloseRoomOnLeave } from "../shared/roomReducer";
import {
  ROOM_REACTIONS,
  type ChartTimeframe,
  type ExtensionStateSnapshot,
  type PhoenixCandle,
  type SyncedChartDrawing,
} from "../shared/roomTypes";
import { AssetIcon } from "./AssetIcon";
import { GoLiveIcon } from "./GoLiveIcon";
import { GlassSwitch } from "./liquidGlass/components";
import { RoomAvatar, RoomAvatarStack } from "./RoomAvatar";
import { RoomMiniChart } from "./RoomMiniChart";
import {
  animated,
  SpringCollapse,
  SPRING_SHEET,
  to,
  useMotionImmediate,
  useTransition,
} from "./motion";

export interface RoomMirrorRequest {
  symbol: string;
  isLong: boolean;
  leverage?: number;
}

interface RoomPanelProps {
  snapshot: ExtensionStateSnapshot;
  currentMarketSymbol: string;
  marketOptions?: string[];
  onSelectMarket?: (nextSymbol: string) => void;
  wide?: boolean;
  desktopWide?: boolean;
  candles?: PhoenixCandle[];
  loadingCandles?: boolean;
  markPrice?: number;
  change24h?: number | null;
  chartTimeframe?: ChartTimeframe;
  onChangeTimeframe?: (tf: ChartTimeframe) => void;
  onSendMessage: (msg: UiToBackgroundMessage) => Promise<void> | void;
  onMirrorIntent?: (req: RoomMirrorRequest) => void;
  /** Compact room management view used inside the phoenix.trade overlay drawer (omits chart & top-pill duplicates). */
  managementOnly?: boolean;
}

/**
 * Streamlined Room tab focused purely on live multiplayer trading & chart collaboration:
 * voice, invite copy, interactive synced mini chart, shared setups -> Mirror via Intent,
 * live positions, reactions, and compact participant roster.
 */
export const RoomPanel: React.FC<RoomPanelProps> = ({
  snapshot,
  currentMarketSymbol,
  marketOptions = ["SOL", "BTC", "ETH", "HYPE", "DOGE", "AVAX"],
  onSelectMarket,
  wide = false,
  desktopWide = false,
  candles = [],
  loadingCandles = false,
  markPrice = 0,
  change24h = null,
  chartTimeframe = "FIVE_MINUTES",
  onChangeTimeframe,
  onSendMessage,
  onMirrorIntent,
  managementOnly = false,
}) => {
  const { room, busy, error, voice, markPrices } = snapshot;
  const [inviteInput, setInviteInput] = useState("");
  const [copiedInvite, setCopiedInvite] = useState(false);
  const [closingMode, setClosingMode] = useState<"leave" | "end" | null>(null);
  const [rosterOpen, setRosterOpen] = useState(false);

  useEffect(() => {
    setClosingMode(null);
    setRosterOpen(false);
    setCopiedInvite(false);
  }, [room?.roomId]);

  const parsedInvite = useMemo(() => parseRoomInvite(inviteInput), [inviteInput]);
  const marketLabel = currentMarketSymbol || room?.marketSymbol || "SOL";

  const copyInviteLink = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedInvite(true);
      setTimeout(() => setCopiedInvite(false), 1_600);
    } catch {}
  };

  const handleMirrorOrApply = (req: RoomMirrorRequest, prefill?: OrderPrefillRequest) => {
    if (onMirrorIntent) {
      onMirrorIntent(req);
      return;
    }
    if (prefill) {
      void onSendMessage({ type: "APPLY_SETUP_TO_TAB", prefill });
    }
  };

  const immediate = useMotionImmediate();

  const setups = useMemo(
    () =>
      (room?.drawings ?? []).filter(
        (d): d is Extract<SyncedChartDrawing, { type: "position_setup" }> =>
          d.type === "position_setup",
      ),
    [room?.drawings],
  );

  const positions = useMemo(() => room?.positions ?? [], [room?.positions]);

  const setupTransitions = useTransition(setups, {
    keys: (s) => s.id,
    initial: { opacity: 1, y: 0, scale: 1 },
    from: { opacity: 0, y: 8, scale: 0.97 },
    enter: { opacity: 1, y: 0, scale: 1 },
    leave: { opacity: 0, y: -4, scale: 0.97 },
    config: SPRING_SHEET,
    immediate,
  });

  const positionTransitions = useTransition(positions, {
    keys: (p) => p.id,
    initial: { opacity: 1, y: 0 },
    from: { opacity: 0, y: 8 },
    enter: { opacity: 1, y: 0 },
    leave: { opacity: 0, y: -4 },
    config: SPRING_SHEET,
    immediate,
  });

  // --- NOT IN ROOM: CLEAN COMPACT LOBBY ---
  if (!room) {
    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <SpringCollapse open={Boolean(error)}>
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
        </SpringCollapse>

        {wide ? (
          <div className="cal-room-lobby-grid">
            {/* Left Card: Pick Market + Start Live Room */}
            <div
              className="cal-lg-card"
              style={{
                padding: 15,
                display: "flex",
                flexDirection: "column",
                justifyContent: "space-between",
                gap: 12,
              }}
            >
              <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                <div>
                  <div style={{ fontSize: 15, fontWeight: 700, letterSpacing: "-0.02em" }}>
                    Start a {marketLabel} room
                  </div>
                  <div style={{ fontSize: 12, color: "#8B93A1", marginTop: 3, lineHeight: 1.45 }}>
                    Synced chart drawings, live positions &amp; voice with mobile and desktop
                    traders.
                  </div>
                </div>

                {onSelectMarket && (
                  <div style={{ display: "flex", alignItems: "center", gap: 5, flexWrap: "wrap" }}>
                    {marketOptions.slice(0, 6).map((mkt) => {
                      const active = mkt.toUpperCase() === marketLabel.toUpperCase();
                      return (
                        <button
                          key={mkt}
                          type="button"
                          className={`cal-lg-chip ${active ? "cal-lg-chip--lime" : ""}`}
                          style={{ height: 26, padding: "0 9px 0 6px", fontSize: 11, gap: 5 }}
                          onClick={() => onSelectMarket(mkt)}
                        >
                          <AssetIcon symbol={mkt} size={14} />
                          <span>{mkt}</span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              <button
                type="button"
                className="cal-pill-btn cal-btn-primary"
                style={{ width: "100%", height: 40 }}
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
                <GoLiveIcon size={15} />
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
            </div>

            {/* Right Card: Join by Room Code or Invite Link */}
            <div
              className="cal-lg-card"
              style={{
                padding: 15,
                display: "flex",
                flexDirection: "column",
                justifyContent: "space-between",
                gap: 12,
              }}
            >
              <div>
                <div style={{ fontSize: 15, fontWeight: 700, letterSpacing: "-0.02em" }}>
                  Join a room
                </div>
                <div style={{ fontSize: 12, color: "#8B93A1", marginTop: 3, lineHeight: 1.45 }}>
                  Paste a 6-character code or invite link from Calovan Mobile or another desktop
                  trader.
                </div>
              </div>

              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                <input
                  type="text"
                  className="cal-input"
                  style={{ width: "100%", height: 38 }}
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
                  style={{ width: "100%", height: 38 }}
                  disabled={!parsedInvite || busy}
                  onClick={() =>
                    void onSendMessage({
                      type: "JOIN_ROOM",
                      rawInvite: inviteInput,
                      venueId: "phoenix",
                    })
                  }
                >
                  {busy ? "Joining…" : "Join room"}
                </button>
              </div>
            </div>
          </div>
        ) : (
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
              <GoLiveIcon size={15} />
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
        )}
      </div>
    );
  }

  // --- CONNECTED ROOM VIEW (ACTIONABLE MULTIPLAYER ONLY) ---
  const inviteUrl = formatRoomInviteUrl(
    room.roomId,
    CALOVAN_ROOM_BASE_URL,
    room.hostVenue || "phoenix",
  );
  const count = Math.max(1, room.participants.length);
  const soloTrader = shouldCloseRoomOnLeave(room);
  const isPresenter = room.presenterId === room.participantId;
  const presenter = room.participants.find((p) => p.id === room.presenterId);
  const activeSpeaker = room.participants.find((p) => p.id === voice.activeSpeakerId);
  const currentMark = markPrice || markPrices[room.marketSymbol.toUpperCase()] || 0;
  const onDifferentMarket =
    Boolean(currentMarketSymbol) &&
    currentMarketSymbol.toUpperCase() !== room.marketSymbol.toUpperCase();

  const voiceWarningNode = (
    <SpringCollapse open={Boolean(voice.error)}>
      {voice.error && (
        <div
          style={{
            padding: "8px 10px",
            borderRadius: 12,
            border: "1px solid rgba(245,185,66,0.45)",
            background: "rgba(245,185,66,0.08)",
            color: "#F5B942",
            fontSize: 11,
            display: "flex",
            alignItems: "flex-start",
            justifyContent: "space-between",
            gap: 8,
            lineHeight: 1.4,
          }}
        >
          <span>{voice.error}</span>
          <button
            type="button"
            aria-label="Dismiss voice notice"
            className="cal-btn-ghost"
            style={{ padding: "0 4px", color: "#F5B942", flexShrink: 0 }}
            onClick={() => void onSendMessage({ type: "CLEAR_VOICE_ERROR" })}
          >
            ×
          </button>
        </div>
      )}
    </SpringCollapse>
  );

  /* 1. Compact Room Identity + Voice Bar */
  const identityCardNode = (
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
              {room.hostVenue && room.hostVenue.toLowerCase() !== "phoenix" && (
                <span style={{ color: "#6F7785", fontWeight: 600 }}>
                  · {formatVenueLabel(room.hostVenue).toUpperCase()} HOST
                </span>
              )}
              {room.locked && <Lock size={9} color="#F5B942" />}
            </div>
            <button
              type="button"
              className="cal-btn-ghost cal-tabular"
              title={copiedInvite ? "Invite link copied" : "Click to copy invite link"}
              onClick={() => void copyInviteLink(inviteUrl)}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 6,
                padding: 0,
                fontSize: 18,
                fontWeight: 800,
                letterSpacing: "0.08em",
                lineHeight: 1.15,
                color: copiedInvite ? "#C4F564" : "#F5F7FA",
              }}
            >
              <span>{copiedInvite ? "Copied" : room.roomId}</span>
              {copiedInvite ? (
                <Check size={13} color="#C4F564" />
              ) : (
                <Copy size={12} color="#7C8594" />
              )}
            </button>
          </div>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
          <button
            type="button"
            title={
              voice.error ? voice.error : voice.micMuted ? "Unmute room voice" : "Mute room voice"
            }
            onClick={() => void onSendMessage({ type: "TOGGLE_MIC" })}
            className={
              voice.micMuted ? "cal-pill-btn cal-btn-outline" : "cal-pill-btn cal-btn-primary"
            }
            style={{
              height: 30,
              padding: "0 11px",
              fontSize: 12,
              ...(voice.micMuted && voice.error
                ? { borderColor: "rgba(245, 185, 66, 0.72)", color: "#F5B942" }
                : {}),
            }}
          >
            {voice.micMuted ? <MicOff size={13} /> : <Mic size={13} />}
            <span>{voice.micMuted ? "Muted" : "Live"}</span>
          </button>
        </div>
      </div>
    </div>
  );

  /* Market mismatch jump CTA */
  const mismatchBannerNode = onDifferentMarket ? (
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
  ) : null;

  /* Compact Live Collaborative Chart (Synced Candles + Calovan Mobile Drawing Tools) */
  const miniChartNode = (
    <RoomMiniChart
      room={room}
      candles={candles}
      loadingCandles={loadingCandles}
      markPrice={currentMark}
      change24h={change24h}
      timeframe={chartTimeframe}
      height={desktopWide ? 280 : wide ? 216 : 172}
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
  );

  /* Secondary Multiplayer Panels (2-column grid when wide, stacked inside desktop-wide right rail) */
  const secondaryPanelsNode =
    setups.length > 0 || room.positions.length > 0 ? (
      <div
        className={desktopWide ? undefined : "cal-room-secondary-grid"}
        style={desktopWide ? { display: "flex", flexDirection: "column", gap: 11 } : undefined}
      >
        {/* 2. Shared Setups -> 1-Tap Mirror via Intent */}
        {setups.length > 0 && (
          <div
            className="cal-lg-card"
            style={{ padding: "11px 13px", display: "flex", flexDirection: "column", gap: 9 }}
          >
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
              <span
                style={{ fontSize: 10, fontWeight: 700, letterSpacing: "0.07em", color: "#8B93A1" }}
              >
                SHARED SETUPS ({setups.length})
              </span>
            </div>
            {setupTransitions((anim, setup) => {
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
                <animated.div
                  style={{
                    padding: "9px 10px",
                    borderRadius: 13,
                    background: "rgba(0, 0, 0, 0.3)",
                    border: "1px solid rgba(255, 255, 255, 0.08)",
                    display: "flex",
                    flexDirection: "column",
                    gap: 7,
                    opacity: anim.opacity,
                    transform: to(
                      [anim.y, anim.scale],
                      (y, s) => `translate3d(0, ${y}px, 0) scale(${s})`,
                    ),
                  }}
                >
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                    }}
                  >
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
                    <span
                      className="cal-lg-chip cal-lg-chip--lime cal-tabular"
                      style={{ padding: "2px 8px", fontSize: 10 }}
                    >
                      {rr}R
                    </span>
                  </div>
                  <div
                    className="cal-tabular"
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      fontSize: 11,
                      color: "#A5AEBB",
                    }}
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
                        handleMirrorOrApply({ symbol: room.marketSymbol, isLong }, prefill)
                      }
                    >
                      {onMirrorIntent ? "Mirror via Intent" : "Use setup on Phoenix"}
                    </button>
                  </div>
                </animated.div>
              );
            })}
          </div>
        )}

        {/* 3. Live Positions */}
        {room.positions.length > 0 && (
          <div
            className="cal-lg-card"
            style={{ padding: "11px 13px", display: "flex", flexDirection: "column", gap: 9 }}
          >
            <div
              style={{ fontSize: 10, fontWeight: 700, letterSpacing: "0.07em", color: "#8B93A1" }}
            >
              LIVE POSITIONS ({room.positions.length})
            </div>
            {positionTransitions((anim, pos, _state, idx) => {
              const owner = room.participants.find((p) => p.id === pos.participantId);
              const liveRoe =
                currentMark > 0
                  ? computePositionRoePercent(pos, currentMark)
                  : (pos.roePercent ?? null);
              return (
                <animated.div
                  style={{
                    display: "flex",
                    flexDirection: "column",
                    gap: 9,
                    opacity: anim.opacity,
                    transform: anim.y.to((y) => `translate3d(0, ${y}px, 0)`),
                  }}
                >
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
                        <div
                          style={{
                            fontWeight: 600,
                            whiteSpace: "nowrap",
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                          }}
                        >
                          {roomParticipantDisplayLabel(owner, pos.participantId)}
                        </div>
                        <div className="cal-tabular" style={{ fontSize: 11, color: "#8B93A1" }}>
                          <span
                            style={{ color: pos.isLong ? "#C4F564" : "#FF766B", fontWeight: 700 }}
                          >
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
                </animated.div>
              );
            })}
          </div>
        )}
      </div>
    ) : null;

  /* 4. Compact Presenter Strip (only when multi-user or someone else presents) */
  const presenterStripNode = !isPresenter ? (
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
      <span
        style={{
          color: "#A5AEBB",
          overflow: "hidden",
          textOverflow: "ellipsis",
          whiteSpace: "nowrap",
        }}
      >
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
  ) : null;

  /* 6. Compact Reactions Strip */
  const reactionsStripNode = (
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
  );

  const participantsListNode = room.participants.map((p) => {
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
            <div
              style={{
                fontWeight: 600,
                whiteSpace: "nowrap",
                overflow: "hidden",
                textOverflow: "ellipsis",
              }}
            >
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
  });

  const hostControlsContentNode = room.isHost ? (
    <>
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
    </>
  ) : null;

  /* 7. Compact Participants + Leave Footer (Expandable Roster & Host Controls) */
  const rosterFooterNode = (
    <div style={{ display: "flex", flexDirection: "column", gap: 8, paddingTop: 2 }}>
      <div
        style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}
      >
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
          <ChevronDown
            size={13}
            color="#7C8594"
            style={{
              transform: rosterOpen ? "rotate(180deg)" : "rotate(0deg)",
              transition: "transform 180ms cubic-bezier(0.22, 1, 0.36, 1)",
              flexShrink: 0,
            }}
          />
        </button>

        <button
          type="button"
          className="cal-lg-chip"
          disabled={closingMode !== null}
          title={soloTrader ? "You're the only trader here — closes the room" : "Leave this room"}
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

      <SpringCollapse open={rosterOpen}>
        <div
          className="cal-lg-card"
          style={{ padding: 11, display: "flex", flexDirection: "column", gap: 9 }}
        >
          {participantsListNode}

          {hostControlsContentNode && (
            <div
              style={{
                display: "flex",
                flexDirection: "column",
                gap: 8,
                paddingTop: 8,
                borderTop: "1px solid rgba(255,255,255,0.08)",
              }}
            >
              {hostControlsContentNode}
            </div>
          )}
        </div>
      </SpringCollapse>
    </div>
  );

  // --- OVERLAY ROOM MANAGEMENT MODE (No chart / mic / reactions duplication with top pill) ---
  if (managementOnly) {
    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        {voiceWarningNode}
        {mismatchBannerNode}
        {presenterStripNode}

        {/* Traders Roster + Invite Copy */}
        <div
          className="cal-lg-card"
          style={{ padding: "11px 12px", display: "flex", flexDirection: "column", gap: 9 }}
        >
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
            }}
          >
            <span
              style={{
                fontSize: 10,
                fontWeight: 700,
                letterSpacing: "0.07em",
                color: "#8B93A1",
                display: "inline-flex",
                alignItems: "center",
                gap: 5,
              }}
            >
              <span>
                TRADERS ({count})
                {activeSpeaker
                  ? ` · ${roomParticipantDisplayLabel(activeSpeaker, activeSpeaker.id)} speaking`
                  : ""}
              </span>
              {room.locked && <Lock size={10} color="#F5B942" />}
            </span>

            <button
              type="button"
              className={`cal-lg-chip cal-tabular ${copiedInvite ? "cal-lg-chip--lime" : ""}`}
              title={copiedInvite ? "Invite link copied" : "Copy room invite link"}
              onClick={() => void copyInviteLink(inviteUrl)}
              style={{ height: 22, padding: "0 8px", fontSize: 10, gap: 4 }}
            >
              {copiedInvite ? <Check size={10} /> : <Copy size={10} />}
              <span>{copiedInvite ? "Copied" : room.roomId}</span>
            </button>
          </div>
          {participantsListNode}
        </div>

        {/* Host Room Controls */}
        {hostControlsContentNode && (
          <div
            className="cal-lg-card"
            style={{ padding: "11px 12px", display: "flex", flexDirection: "column", gap: 9 }}
          >
            <span
              style={{ fontSize: 10, fontWeight: 700, letterSpacing: "0.07em", color: "#8B93A1" }}
            >
              ROOM CONTROLS
            </span>
            {hostControlsContentNode}
          </div>
        )}

        {secondaryPanelsNode}
      </div>
    );
  }

  if (desktopWide) {
    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 11 }}>
        {voiceWarningNode}
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "minmax(0, 1.45fr) minmax(260px, 330px)",
            gap: 12,
            alignItems: "start",
          }}
        >
          <div style={{ display: "flex", flexDirection: "column", gap: 10, minWidth: 0 }}>
            {miniChartNode}
            {reactionsStripNode}
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 10, minWidth: 0 }}>
            {identityCardNode}
            {mismatchBannerNode}
            {presenterStripNode}
            {secondaryPanelsNode}
            {rosterFooterNode}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 11 }}>
      {voiceWarningNode}
      {identityCardNode}
      {mismatchBannerNode}
      {miniChartNode}
      {secondaryPanelsNode}
      {presenterStripNode}
      {reactionsStripNode}
      {rosterFooterNode}
    </div>
  );
};
