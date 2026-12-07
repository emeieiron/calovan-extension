import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  Copy,
  Crosshair,
  ExternalLink,
  Lock,
  Mic,
  MicOff,
  Minus,
  PanelRightOpen,
  Radio,
  Trash2,
  TrendingDown,
  TrendingUp,
  UserMinus,
  VolumeX,
  Wallet,
} from "lucide-react";
import type { TvQuickToolAction } from "../content/tradingViewBridge";
import type { OrderPrefillRequest, UiToBackgroundMessage } from "../shared/extensionMessages";
import {
  formatPrice,
  formatSignedPercent,
  formatVenueLabel,
  roomParticipantDisplayLabel,
} from "../shared/identicon";
import { formatRoomInviteUrl, parseRoomInvite } from "../shared/roomInvite";
import { computePositionRoePercent } from "../shared/roomReducer";
import {
  ROOM_REACTIONS,
  type ExtensionStateSnapshot,
  type SyncedChartDrawing,
} from "../shared/roomTypes";
import { isValidSolanaAddress } from "../venues/phoenix/phoenixApi";
import { AssetIcon } from "./AssetIcon";
import { RoomAvatar } from "./RoomAvatar";

interface RoomPanelProps {
  snapshot: ExtensionStateSnapshot;
  currentMarketSymbol: string;
  onSendMessage: (msg: UiToBackgroundMessage) => Promise<void> | void;
  onApplySetup?: (prefill: OrderPrefillRequest) => void;
  onDetectWallet?: () => Promise<string | null>;
  tvConnected?: boolean;
  laserEnabled?: boolean;
  onToggleLaser?: () => void;
  onQuickTool?: (action: TvQuickToolAction) => void;
  showSidePanelAction?: boolean;
  showOpenPhoenixButton?: boolean;
}

export const RoomPanel: React.FC<RoomPanelProps> = ({
  snapshot,
  currentMarketSymbol,
  onSendMessage,
  onApplySetup,
  onDetectWallet,
  tvConnected = false,
  laserEnabled = false,
  onToggleLaser,
  onQuickTool,
  showSidePanelAction = false,
  showOpenPhoenixButton = false,
}) => {
  const { room, busy, error, voice, preferences, markPrices } = snapshot;
  const [inviteInput, setInviteInput] = useState("");
  const [aliasDraft, setAliasDraft] = useState(preferences.displayName);
  const [walletDraft, setWalletDraft] = useState(preferences.walletAddress);
  const [jupKeyDraft, setJupKeyDraft] = useState(preferences.jupiterApiKey);
  const [walletFeedback, setWalletFeedback] = useState<string | null>(null);
  const [copiedMode, setCopiedMode] = useState<"url" | "code" | null>(null);
  const [closingMode, setClosingMode] = useState<"leave" | "end" | null>(null);
  const aliasFocusedRef = useRef(false);
  const walletFocusedRef = useRef(false);
  const jupKeyFocusedRef = useRef(false);

  // Keep draft inputs in sync when updated from another Chrome window / popup / side panel
  useEffect(() => {
    if (!aliasFocusedRef.current) setAliasDraft(preferences.displayName);
  }, [preferences.displayName]);

  useEffect(() => {
    if (!walletFocusedRef.current) setWalletDraft(preferences.walletAddress);
  }, [preferences.walletAddress]);

  useEffect(() => {
    if (!jupKeyFocusedRef.current) setJupKeyDraft(preferences.jupiterApiKey);
  }, [preferences.jupiterApiKey]);

  useEffect(() => {
    setClosingMode(null);
  }, [room?.roomId]);

  const parsedInvite = useMemo(() => parseRoomInvite(inviteInput), [inviteInput]);
  const marketLabel = currentMarketSymbol || room?.marketSymbol || "SOL";

  const copyText = async (text: string, mode: "url" | "code") => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedMode(mode);
      setTimeout(() => setCopiedMode(null), 1_800);
    } catch {
      // Ignore clipboard failures
    }
  };

  const handleApplySetup = (prefill: OrderPrefillRequest) => {
    if (onApplySetup) {
      onApplySetup(prefill);
    } else {
      void onSendMessage({ type: "APPLY_SETUP_TO_TAB", prefill });
    }
  };

  const handleDetectWallet = async () => {
    setWalletFeedback(null);
    if (!onDetectWallet) return;
    const detected = await onDetectWallet();
    if (detected && isValidSolanaAddress(detected)) {
      setWalletDraft(detected);
      await onSendMessage({ type: "LINK_WALLET", walletAddress: detected });
      setWalletFeedback("Linked wallet from page (read-only).");
    } else {
      setWalletFeedback("Connect Solflare/Phantom on phoenix.trade first, or paste your address.");
    }
  };

  const handleSaveWallet = async () => {
    const trimmed = walletDraft.trim();
    if (trimmed && !isValidSolanaAddress(trimmed)) {
      setWalletFeedback("Enter a valid Solana public address (32–44 base58 chars).");
      return;
    }
    setWalletFeedback(null);
    await onSendMessage({ type: "LINK_WALLET", walletAddress: trimmed });
    setWalletFeedback(trimmed ? "Wallet linked (read-only live sync active)." : "Wallet unlinked.");
  };

  const setups = useMemo(
    () =>
      (room?.drawings ?? []).filter(
        (d): d is Extract<SyncedChartDrawing, { type: "position_setup" }> =>
          d.type === "position_setup",
      ),
    [room?.drawings],
  );

  // --- NOT IN ROOM VIEW ---
  if (!room) {
    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
          <div>
            <div style={{ fontSize: 18, fontWeight: 600, letterSpacing: "-0.02em" }}>Live room</div>
            <div style={{ fontSize: 12, color: "#A3A3A3", marginTop: 2 }}>
              Trade {marketLabel} together on Phoenix with synced setups, positions &amp; voice.
            </div>
          </div>
          {showSidePanelAction && (
            <button
              type="button"
              className="cal-btn-ghost"
              title="Open in Chrome Side Panel"
              onClick={() => void onSendMessage({ type: "OPEN_SIDE_PANEL" })}
            >
              <PanelRightOpen size={16} />
            </button>
          )}
        </div>

        {error && (
          <div
            style={{
              padding: "10px 12px",
              borderRadius: 12,
              border: "1px solid #FF766B",
              background: "rgba(255,118,107,0.08)",
              color: "#FF766B",
              fontSize: 12,
              display: "flex",
              justifyContent: "space-between",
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

        <button
          type="button"
          className="cal-pill-btn cal-btn-primary"
          style={{ width: "100%", height: 44 }}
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

        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <div style={{ flex: 1, height: 1, background: "#1F1F1F" }} />
          <span style={{ fontSize: 12, color: "#8B8D89" }}>or join</span>
          <div style={{ flex: 1, height: 1, background: "#1F1F1F" }} />
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <input
            type="text"
            className="cal-input"
            value={inviteInput}
            placeholder="Room code (e.g. 2XWXNU) or invite link"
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
            style={{ width: "100%", height: 42 }}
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

        {showOpenPhoenixButton && (
          <button
            type="button"
            className="cal-pill-btn cal-btn-outline"
            style={{ width: "100%", height: 38, fontSize: 12, color: "#A3A3A3" }}
            onClick={() => void onSendMessage({ type: "OPEN_PHOENIX_MARKET", symbol: marketLabel })}
          >
            <ExternalLink size={14} />
            Open phoenix.trade/{marketLabel}
          </button>
        )}

        <div
          className="cal-card"
          style={{ padding: "10px 12px", display: "flex", flexDirection: "column", gap: 8 }}
        >
          <div style={{ fontSize: 11, color: "#8B8D89", fontWeight: 600 }}>PICTURE-IN-PICTURE</div>
          <ToggleRow
            label="Auto-PiP when closing Phoenix"
            checked={preferences.autoPipOnClose}
            onChange={(v) =>
              void onSendMessage({ type: "UPDATE_PREFERENCES", patch: { autoPipOnClose: v } })
            }
          />
          <ToggleRow
            label="Auto-PiP when switching tabs"
            checked={preferences.autoPipOnTabSwitch}
            onChange={(v) =>
              void onSendMessage({ type: "UPDATE_PREFERENCES", patch: { autoPipOnTabSwitch: v } })
            }
          />
        </div>
      </div>
    );
  }

  // --- CONNECTED ROOM VIEW ---
  const inviteUrl = formatRoomInviteUrl(room.roomId, preferences.roomBaseUrl, "phoenix");
  const count = Math.max(1, room.participants.length);
  const isPresenter = room.presenterId === room.participantId;
  const presenter = room.participants.find((p) => p.id === room.presenterId);
  const currentMark = markPrices[room.marketSymbol.toUpperCase()] ?? 0;
  const onDifferentMarket =
    Boolean(currentMarketSymbol) &&
    currentMarketSymbol.toUpperCase() !== room.marketSymbol.toUpperCase();

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      {/* Header */}
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
        <div>
          <div style={{ fontSize: 17, fontWeight: 600, letterSpacing: "-0.02em" }}>Live room</div>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 7,
              fontSize: 12,
              color: "#A3A3A3",
              marginTop: 2,
            }}
          >
            <span className={room.connected ? "cal-dot-live" : "cal-dot-offline"} />
            <span>
              {room.connected
                ? `Connected · ${count} ${count === 1 ? "trader" : "traders"}${room.locked ? " · Locked" : ""}`
                : "Reconnecting…"}
            </span>
          </div>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
          <button
            type="button"
            title={voice.micMuted ? "Unmute room voice" : "Mute room voice"}
            onClick={() => void onSendMessage({ type: "TOGGLE_MIC" })}
            style={{
              width: 34,
              height: 34,
              borderRadius: 999,
              border: `1px solid ${voice.micMuted ? "#2A2A2A" : "#C4F564"}`,
              background: voice.micMuted ? "#232323" : "#C4F564",
              color: voice.micMuted ? "#F5F5F5" : "#0A0A0A",
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            {voice.micMuted ? <MicOff size={15} /> : <Mic size={15} />}
          </button>
          {showSidePanelAction && (
            <button
              type="button"
              className="cal-btn-ghost"
              title="Open in Chrome Side Panel"
              onClick={() => void onSendMessage({ type: "OPEN_SIDE_PANEL" })}
            >
              <PanelRightOpen size={15} />
            </button>
          )}
        </div>
      </div>

      {/* Voice error / status */}
      {voice.error && (
        <div
          style={{
            padding: "8px 10px",
            borderRadius: 10,
            border: "1px solid #F5B942",
            color: "#F5B942",
            fontSize: 12,
          }}
        >
          {voice.error}
        </div>
      )}

      {/* Room Code Card */}
      <div className="cal-card" style={{ padding: "12px 14px", display: "flex", flexDirection: "column", gap: 6 }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
          <div>
            <div
              style={{
                fontSize: 11,
                color: "#8B8D89",
                display: "inline-flex",
                alignItems: "center",
                gap: 5,
              }}
            >
              <span>Room code ·</span>
              <AssetIcon symbol={room.marketSymbol} size={14} />
              <span style={{ color: "#D4D4D4", fontWeight: 600 }}>{room.marketSymbol}</span>
            </div>
            <div
              className="cal-tabular"
              style={{ fontSize: 22, fontWeight: 700, letterSpacing: "0.08em", lineHeight: 1.2 }}
            >
              {room.roomId}
            </div>
          </div>
          <div style={{ display: "flex", gap: 6 }}>
            <button
              type="button"
              className="cal-btn-ghost"
              style={{ color: "#C4F564", fontSize: 12, display: "inline-flex", alignItems: "center", gap: 4 }}
              onClick={() => void copyText(room.roomId, "code")}
            >
              {copiedMode === "code" ? <Check size={14} /> : <Copy size={14} />}
              {copiedMode === "code" ? "Copied" : "Code"}
            </button>
            <button
              type="button"
              className="cal-btn-ghost"
              style={{ color: "#C4F564", fontSize: 12, display: "inline-flex", alignItems: "center", gap: 4 }}
              onClick={() => void copyText(inviteUrl, "url")}
            >
              {copiedMode === "url" ? <Check size={14} /> : <Copy size={14} />}
              {copiedMode === "url" ? "Copied" : "Link"}
            </button>
          </div>
        </div>
        <div
          style={{
            fontSize: 11,
            color: "#8B8D89",
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
          }}
        >
          {inviteUrl}
        </div>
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

      {/* Native TradingView Sync Card */}
      {onQuickTool && (
        <div
          className="cal-card"
          style={{
            padding: "10px 12px",
            display: "flex",
            flexDirection: "column",
            gap: 8,
          }}
        >
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, fontWeight: 600 }}>
              <span className={tvConnected ? "cal-dot-live" : "cal-dot-offline"} />
              <span>{tvConnected ? "TradingView Chart Synced" : "Attaching to TradingView…"}</span>
            </div>
            <span className="cal-tabular" style={{ fontSize: 11, color: "#8B8D89" }}>
              {room.drawings.length} {room.drawings.length === 1 ? "drawing" : "drawings"}
            </span>
          </div>
          <div style={{ fontSize: 11, color: "#8B8D89", lineHeight: 1.4 }}>
            Use Phoenix&apos;s native TradingView toolbar (Trend, Level, Fib, Long/Short, Box) — drawings &amp; positions sync live.
          </div>
          {(!room.hostOnlyDraw || room.isHost) && !onDifferentMarket && (
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
              <button
                type="button"
                className="cal-pill-btn cal-btn-outline"
                style={{ height: 28, padding: "0 10px", fontSize: 11, color: "#C4F564" }}
                disabled={!tvConnected}
                onClick={() => onQuickTool({ action: "drop_long" })}
              >
                <TrendingUp size={12} />
                + Long
              </button>
              <button
                type="button"
                className="cal-pill-btn cal-btn-outline"
                style={{ height: 28, padding: "0 10px", fontSize: 11, color: "#FF766B" }}
                disabled={!tvConnected}
                onClick={() => onQuickTool({ action: "drop_short" })}
              >
                <TrendingDown size={12} />
                + Short
              </button>
              <button
                type="button"
                className="cal-pill-btn cal-btn-outline"
                style={{ height: 28, padding: "0 10px", fontSize: 11, color: "#64D9E7" }}
                disabled={!tvConnected}
                onClick={() => onQuickTool({ action: "drop_level" })}
              >
                <Minus size={12} />
                + Level
              </button>
              {onToggleLaser && (
                <button
                  type="button"
                  className="cal-pill-btn cal-btn-outline"
                  style={{
                    height: 28,
                    padding: "0 10px",
                    fontSize: 11,
                    borderColor: laserEnabled ? "#C4F564" : undefined,
                    color: laserEnabled ? "#C4F564" : "#A3A3A3",
                  }}
                  disabled={!tvConnected}
                  onClick={onToggleLaser}
                >
                  <Crosshair size={12} />
                  {laserEnabled ? "Laser On" : "Laser"}
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {/* Quick Reactions */}
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
        {ROOM_REACTIONS.map((r) => (
          <button
            key={r.kind}
            type="button"
            className="cal-pill-btn cal-btn-outline"
            style={{ height: 30, padding: "0 11px", fontSize: 12, fontWeight: 500 }}
            onClick={() => void onSendMessage({ type: "SEND_REACTION", kind: r.kind })}
          >
            {r.label}
          </button>
        ))}
      </div>

      {/* Shared Setups (Apply directly to Phoenix native form) */}
      {setups.length > 0 && (
        <div className="cal-card" style={{ padding: "10px 12px", display: "flex", flexDirection: "column", gap: 8 }}>
          <div style={{ fontSize: 11, color: "#8B8D89", fontWeight: 600 }}>
            SHARED SETUPS ({setups.length})
          </div>
          {setups.map((setup) => {
            const isLong = setup.targetPrice >= setup.entryPrice;
            const risk = Math.abs(setup.entryPrice - setup.stopPrice);
            const reward = Math.abs(setup.targetPrice - setup.entryPrice);
            const rr = risk > 1e-9 ? (reward / risk).toFixed(1) : "—";
            return (
              <div
                key={setup.id}
                style={{
                  padding: "8px 10px",
                  borderRadius: 10,
                  background: "#0A0A0A",
                  border: "1px solid #1F1F1F",
                  display: "flex",
                  flexDirection: "column",
                  gap: 6,
                }}
              >
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", fontSize: 12 }}>
                  <span
                    style={{
                      fontWeight: 600,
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
                  <span className="cal-tabular" style={{ color: "#A3A3A3" }}>
                    {rr}R
                  </span>
                </div>
                <div
                  className="cal-tabular"
                  style={{ display: "flex", justifyContent: "space-between", fontSize: 11, color: "#A3A3A3" }}
                >
                  <span>Entry {formatPrice(setup.entryPrice)}</span>
                  <span style={{ color: "#C4F564" }}>TP {formatPrice(setup.targetPrice)}</span>
                  <span style={{ color: "#FF766B" }}>SL {formatPrice(setup.stopPrice)}</span>
                </div>
                <button
                  type="button"
                  className="cal-pill-btn cal-btn-primary"
                  style={{ height: 30, fontSize: 12 }}
                  onClick={() =>
                    handleApplySetup({
                      marketId: room.marketSymbol,
                      isLong,
                      entryPrice: setup.entryPrice,
                      targetPrice: setup.targetPrice,
                      stopPrice: setup.stopPrice,
                    })
                  }
                >
                  Use setup on Phoenix
                </button>
              </div>
            );
          })}
        </div>
      )}

      {/* Live Synced Positions */}
      {room.positions.length > 0 && (
        <div className="cal-card" style={{ padding: "10px 12px", display: "flex", flexDirection: "column", gap: 8 }}>
          <div style={{ fontSize: 11, color: "#8B8D89", fontWeight: 600 }}>
            OPEN POSITIONS ({room.positions.length})
          </div>
          {room.positions.map((pos) => {
            const owner = room.participants.find((p) => p.id === pos.participantId);
            const liveRoe =
              currentMark > 0
                ? computePositionRoePercent(pos, currentMark)
                : pos.roePercent ?? null;
            return (
              <div
                key={pos.id}
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                  fontSize: 12,
                }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                  <RoomAvatar seed={pos.avatarSeed} size={22} />
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontWeight: 600, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                      {roomParticipantDisplayLabel(owner, pos.participantId)}
                    </div>
                    <div className="cal-tabular" style={{ fontSize: 11, color: "#A3A3A3" }}>
                      <span style={{ color: pos.isLong ? "#C4F564" : "#FF766B", fontWeight: 600 }}>
                        {pos.isLong ? "LONG" : "SHORT"} {pos.leverage}x
                      </span>{" "}
                      @ {formatPrice(pos.entryPrice)}
                      {pos.sizeLabel ? ` · ${pos.sizeLabel}` : ""}
                    </div>
                  </div>
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
                  {liveRoe !== null && (
                    <span
                      className="cal-tabular"
                      style={{
                        fontWeight: 600,
                        color: liveRoe >= 0 ? "#C4F564" : "#FF766B",
                      }}
                    >
                      {formatSignedPercent(liveRoe)}
                    </span>
                  )}
                  {!pos.isSelf && (
                    <button
                      type="button"
                      className="cal-pill-btn cal-btn-outline"
                      style={{ height: 26, padding: "0 8px", fontSize: 11 }}
                      onClick={() =>
                        handleApplySetup({
                          marketId: room.marketSymbol,
                          isLong: pos.isLong,
                          entryPrice: pos.entryPrice,
                          leverage: pos.leverage,
                        })
                      }
                    >
                      Mirror
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Presenter Bar */}
      <div
        className="cal-card"
        style={{
          padding: "9px 12px",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
          fontSize: 12,
        }}
      >
        <span style={{ color: "#A3A3A3", minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
          {isPresenter
            ? "You are presenting"
            : `${roomParticipantDisplayLabel(presenter, room.presenterId)} presenting`}
        </span>
        <div style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
          {!isPresenter && (
            <button
              type="button"
              className="cal-btn-ghost"
              style={{
                color: room.followingPresenter ? "#64D9E7" : "#A3A3A3",
                fontSize: 11,
                padding: "2px 6px",
              }}
              onClick={() =>
                void onSendMessage({
                  type: "SET_FOLLOW_PRESENTER",
                  following: !room.followingPresenter,
                })
              }
            >
              {room.followingPresenter ? "Syncing view" : "Follow view"}
            </button>
          )}
          {!isPresenter && (!room.hostOnlyDraw || room.isHost) && (
            <button
              type="button"
              className="cal-btn-ghost"
              style={{ color: "#C4F564", fontSize: 12 }}
              onClick={() =>
                void onSendMessage({
                  type: "SEND_ROOM_COMMAND",
                  command: { type: "set_presenter", participantId: room.participantId },
                })
              }
            >
              Take control
            </button>
          )}
        </div>
      </div>

      {/* Phoenix Wallet Read-Only Link */}
      <div className="cal-card" style={{ padding: "10px 12px", display: "flex", flexDirection: "column", gap: 8 }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
          <span style={{ fontSize: 11, color: "#8B8D89", fontWeight: 600, display: "inline-flex", alignItems: "center", gap: 5 }}>
            <Wallet size={13} />
            PHOENIX WALLET (READ-ONLY SYNC)
          </span>
          {onDetectWallet && (
            <button
              type="button"
              className="cal-btn-ghost"
              style={{ color: "#C4F564", fontSize: 11, padding: "2px 6px" }}
              onClick={() => void handleDetectWallet()}
            >
              Auto-detect
            </button>
          )}
        </div>
        <div style={{ display: "flex", gap: 6 }}>
          <input
            type="text"
            className="cal-input"
            style={{ height: 34, fontSize: 12 }}
            placeholder="Solana address for live positions & callouts"
            value={walletDraft}
            onFocus={() => {
              walletFocusedRef.current = true;
            }}
            onBlur={() => {
              walletFocusedRef.current = false;
            }}
            onChange={(e) => setWalletDraft(e.target.value)}
          />
          <button
            type="button"
            className="cal-pill-btn cal-btn-outline"
            style={{ height: 34, padding: "0 12px", fontSize: 12, flexShrink: 0 }}
            onClick={() => void handleSaveWallet()}
          >
            Save
          </button>
        </div>
        {walletFeedback && <div style={{ fontSize: 11, color: "#A3A3A3" }}>{walletFeedback}</div>}
      </div>

      {/* Name & Privacy */}
      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        <div style={{ fontSize: 11, color: "#8B8D89", fontWeight: 600 }}>YOUR NAME &amp; PRIVACY</div>
        <div style={{ display: "flex", gap: 6 }}>
          <input
            type="text"
            className="cal-input"
            style={{ height: 36, fontSize: 12 }}
            placeholder="Display name (optional)"
            maxLength={32}
            value={aliasDraft}
            onFocus={() => {
              aliasFocusedRef.current = true;
            }}
            onChange={(e) => setAliasDraft(e.target.value)}
            onBlur={() => {
              aliasFocusedRef.current = false;
              void onSendMessage({
                type: "UPDATE_PREFERENCES",
                patch: { displayName: aliasDraft.trim() },
              });
            }}
          />
        </div>
        <ToggleRow
          label="Share my position"
          checked={preferences.sharePosition}
          onChange={(v) => void onSendMessage({ type: "UPDATE_PREFERENCES", patch: { sharePosition: v } })}
        />
        <ToggleRow
          label="Hide position size"
          checked={preferences.hidePositionSize}
          onChange={(v) => void onSendMessage({ type: "UPDATE_PREFERENCES", patch: { hidePositionSize: v } })}
        />
        <ToggleRow
          label="Auto-follow host market"
          checked={preferences.autoFollowMarket}
          onChange={(v) => void onSendMessage({ type: "UPDATE_PREFERENCES", patch: { autoFollowMarket: v } })}
        />
        <ToggleRow
          label="Auto-PiP when closing Phoenix"
          checked={preferences.autoPipOnClose}
          onChange={(v) => void onSendMessage({ type: "UPDATE_PREFERENCES", patch: { autoPipOnClose: v } })}
        />
        <ToggleRow
          label="Auto-PiP when switching tabs"
          checked={preferences.autoPipOnTabSwitch}
          onChange={(v) => void onSendMessage({ type: "UPDATE_PREFERENCES", patch: { autoPipOnTabSwitch: v } })}
        />
        <input
          type="password"
          className="cal-input"
          style={{ height: 34, fontSize: 12 }}
          placeholder="Jupiter API key (optional · portal.jup.ag)"
          value={jupKeyDraft}
          onFocus={() => {
            jupKeyFocusedRef.current = true;
          }}
          onChange={(e) => setJupKeyDraft(e.target.value)}
          onBlur={() => {
            jupKeyFocusedRef.current = false;
            void onSendMessage({
              type: "UPDATE_PREFERENCES",
              patch: { jupiterApiKey: jupKeyDraft.trim() },
            });
          }}
        />
      </div>

      {/* Host Controls */}
      {room.isHost && (
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <div style={{ fontSize: 11, color: "#8B8D89", fontWeight: 600 }}>HOST CONTROLS</div>
          <ToggleRow
            label="Host-only drawing"
            checked={room.hostOnlyDraw}
            onChange={(v) =>
              void onSendMessage({
                type: "SEND_ROOM_COMMAND",
                command: { type: "set_settings", hostOnlyDraw: v },
              })
            }
          />
          <ToggleRow
            label="Lock room"
            checked={room.locked}
            onChange={(v) =>
              void onSendMessage({
                type: "SEND_ROOM_COMMAND",
                command: { type: "set_settings", locked: v },
              })
            }
          />
          {room.drawings.length > 0 && (
            <button
              type="button"
              className="cal-pill-btn cal-btn-outline"
              style={{ height: 34, fontSize: 12 }}
              onClick={() =>
                void onSendMessage({
                  type: "SEND_ROOM_COMMAND",
                  command: { type: "clear_drawings" },
                })
              }
            >
              <Trash2 size={13} />
              Clear all drawings
            </button>
          )}
        </div>
      )}

      {/* Participants */}
      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        <div style={{ fontSize: 11, color: "#8B8D89", fontWeight: 600 }}>IN ROOM</div>
        {room.participants.map((p) => {
          const isSelf = p.id === room.participantId;
          const isMemberHost = p.id === room.ownerId || p.role === "owner";
          const isMemberPresenter = p.id === room.presenterId;
          const speaking = voice.activeSpeakerId === p.id;
          const unmuted = voice.unmutedParticipantIds.includes(p.id);
          const tags = [
            isSelf ? "You" : null,
            isMemberHost ? "Host" : null,
            isMemberPresenter ? "Presenting" : null,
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
                <RoomAvatar seed={p.avatarSeed} size={24} speaking={speaking} />
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontWeight: 500, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                    {roomParticipantDisplayLabel(p, p.id)}
                  </div>
                  {tags && <div style={{ fontSize: 11, color: "#8B8D89" }}>{tags}</div>}
                </div>
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: 4, flexShrink: 0 }}>
                <span style={{ color: unmuted ? "#C4F564" : "#8B8D89", display: "inline-flex" }}>
                  {unmuted ? <Mic size={14} /> : <MicOff size={14} />}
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
                      <VolumeX size={14} />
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
                      <UserMinus size={14} />
                    </button>
                  </>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {/* Leave / End CTAs */}
      <div style={{ display: "flex", flexDirection: "column", gap: 8, paddingTop: 4 }}>
        <button
          type="button"
          className="cal-pill-btn cal-btn-outline"
          style={{ width: "100%" }}
          disabled={closingMode !== null}
          onClick={() => {
            if (closingMode !== null) return;
            setClosingMode("leave");
            void Promise.resolve(onSendMessage({ type: "LEAVE_ROOM" })).finally(() => {
              setClosingMode(null);
            });
          }}
        >
          {closingMode === "leave" ? "Leaving…" : "Leave room"}
        </button>
        {room.isHost && (
          <button
            type="button"
            className="cal-pill-btn cal-btn-danger"
            style={{ width: "100%" }}
            disabled={closingMode !== null}
            onClick={() => {
              if (closingMode !== null) return;
              setClosingMode("end");
              void Promise.resolve(onSendMessage({ type: "END_ROOM" })).finally(() => {
                setClosingMode(null);
              });
            }}
          >
            <Lock size={14} />
            {closingMode === "end" ? "Ending room…" : "End room for everyone"}
          </button>
        )}
      </div>
    </div>
  );
};

const ToggleRow: React.FC<{
  label: string;
  checked: boolean;
  onChange: (next: boolean) => void;
}> = ({ label, checked, onChange }) => (
  <div
    style={{
      display: "flex",
      alignItems: "center",
      justifyContent: "space-between",
      gap: 12,
      fontSize: 13,
    }}
  >
    <span>{label}</span>
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      className="cal-switch"
      onClick={() => onChange(!checked)}
    >
      <span className="cal-switch-thumb" />
    </button>
  </div>
);
