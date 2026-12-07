import React, { useMemo } from "react";
import {
  ExternalLink,
  Maximize2,
  Mic,
  MicOff,
  Pin,
  X,
} from "lucide-react";
import type { UiToBackgroundMessage } from "../shared/extensionMessages";
import {
  formatPrice,
  formatSignedPercent,
  roomParticipantDisplayLabel,
} from "../shared/identicon";
import { parseRoom5mCallout } from "../shared/room5mSocial";
import { computePositionRoePercent } from "../shared/roomReducer";
import type { ExtensionStateSnapshot, SyncedChartDrawing } from "../shared/roomTypes";
import { AssetIcon } from "./AssetIcon";
import { GlassSurface } from "./liquidGlass/components";
import { RoomAvatarStack } from "./RoomAvatar";
import type { RoomMirrorRequest, RoomPredictRequest } from "./RoomPanel";

interface PipMiniStripProps {
  snapshot: ExtensionStateSnapshot;
  symbol: string;
  markPrice: number;
  change24h: number | null;
  connected: boolean;
  onSendMessage: (msg: UiToBackgroundMessage) => Promise<unknown> | void;
  onExpandToTrade: () => void;
  onExpandAndMirror: (req: RoomMirrorRequest) => void;
  onExpandAndPredict: (req: RoomPredictRequest) => void;
  onFocusPhoenixTab?: (symbol: string) => void;
  onPinOnTop?: () => void;
  onClose?: () => void;
}

/**
 * Slim Liquid Glass Live Room Mini-Strip for Auto-Follow PiP (~376×140).
 * Keeps live price, room voice, speaking avatars, and instant 1-tap Mirror callouts
 * floating cleanly without blocking other tabs — expands smoothly to full Trade on click.
 */
export const PipMiniStrip: React.FC<PipMiniStripProps> = ({
  snapshot,
  symbol,
  markPrice,
  change24h,
  connected,
  onSendMessage,
  onExpandToTrade,
  onExpandAndMirror,
  onExpandAndPredict,
  onFocusPhoenixTab,
  onPinOnTop,
  onClose,
}) => {
  const { room, voice } = snapshot;

  const latestSetup = useMemo(() => {
    const setups = (room?.drawings ?? []).filter(
      (d): d is Extract<SyncedChartDrawing, { type: "position_setup" }> =>
        d.type === "position_setup",
    );
    return setups[setups.length - 1] ?? null;
  }, [room?.drawings]);

  const highlightPosition = useMemo(() => {
    if (!room || room.positions.length === 0) return null;
    return room.positions.find((p) => !p.isSelf) ?? room.positions[0];
  }, [room]);

  const activeSpeaker = room?.participants.find((p) => p.id === voice.activeSpeakerId);
  const callout = room?.activeCalloutBanner ?? null;
  const callout5m = parseRoom5mCallout(callout);

  return (
    <div
      className="cal-glass-stage"
      style={{
        height: "100%",
        width: "100%",
        padding: 8,
        display: "flex",
        flexDirection: "column",
        justifyContent: "center",
      }}
    >
      <GlassSurface
        radius={22}
        refraction={18}
        bezel={0.34}
        blur={8}
        specular={0.54}
        tone={callout ? (callout.isLong ? "lime" : "coral") : room?.connected ? "lime" : "obsidian"}
        style={{ padding: "10px 11px" }}
      >
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          {/* Row 1: Compact Ticker + Voice + Pin + Expand */}
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 6,
            }}
          >
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: 5,
                minWidth: 0,
                overflow: "hidden",
              }}
            >
              <span className={connected || room?.connected ? "cal-dot-live" : "cal-dot-offline"} />
              <AssetIcon symbol={symbol} size={16} />
              <span style={{ fontSize: 12, fontWeight: 700, flexShrink: 0 }}>{symbol}</span>
              <span className="cal-tabular" style={{ fontSize: 13, fontWeight: 700, flexShrink: 0 }}>
                {markPrice > 0 ? formatPrice(markPrice) : "—"}
              </span>
              {change24h !== null && (
                <span
                  className="cal-tabular"
                  style={{
                    fontSize: 11,
                    fontWeight: 700,
                    color: change24h >= 0 ? "#C4F564" : "#FF766B",
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                  }}
                >
                  {formatSignedPercent(change24h)}
                </span>
              )}
            </div>

            <div style={{ display: "flex", alignItems: "center", gap: 4, flexShrink: 0 }}>
              {room && (
                <button
                  type="button"
                  title={voice.micMuted ? "Unmute room voice" : "Mute room voice"}
                  onClick={() => void onSendMessage({ type: "TOGGLE_MIC" })}
                  className={voice.micMuted ? "cal-lg-icon-btn" : "cal-lg-icon-btn cal-lg-icon-btn--lime"}
                  style={{ width: 26, height: 26 }}
                >
                  {voice.micMuted ? <MicOff size={12} /> : <Mic size={12} />}
                </button>
              )}

              {onPinOnTop && (
                <button
                  type="button"
                  className="cal-lg-icon-btn"
                  title="Pin Always-On-Top above all tabs and apps"
                  style={{ width: 26, height: 26, color: "#64D9E7", borderColor: "rgba(100,217,231,0.34)" }}
                  onClick={onPinOnTop}
                >
                  <Pin size={12} />
                </button>
              )}

              <button
                type="button"
                className="cal-lg-chip cal-lg-chip--lime"
                title="Expand to full Perps composer"
                style={{ height: 26, padding: "0 8px", fontSize: 11, gap: 4 }}
                onClick={onExpandToTrade}
              >
                <span>Perps</span>
                <Maximize2 size={10} />
              </button>

              {onClose && (
                <button
                  type="button"
                  className="cal-lg-icon-btn"
                  title="Close floating bar"
                  style={{ width: 26, height: 26 }}
                  onClick={onClose}
                >
                  <X size={12} />
                </button>
              )}
            </div>
          </div>

          {/* Row 2: Dynamic Context Strip (5m Callout -> Perp Callout -> Setup -> Position -> Room Presence) */}
          {callout5m ? (
            <div
              className="cal-lg-card"
              style={{
                padding: "7px 9px 7px 8px",
                borderRadius: 13,
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                <span
                  style={{
                    width: 3,
                    height: 24,
                    borderRadius: 999,
                    background: callout5m.isUp ? "#C4F564" : "#FF766B",
                    boxShadow: callout5m.isUp
                      ? "0 0 10px rgba(196,245,100,0.75)"
                      : "0 0 10px rgba(255,118,107,0.75)",
                    flexShrink: 0,
                  }}
                />
                <div style={{ minWidth: 0, fontSize: 11, lineHeight: 1.3 }}>
                  <div style={{ whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                    <strong>
                      {roomParticipantDisplayLabel(
                        room?.participants.find((p) => p.id === callout5m.participantId),
                        callout5m.participantId,
                      )}
                    </strong>{" "}
                    <strong style={{ color: callout5m.isUp ? "#C4F564" : "#FF766B" }}>
                      5m {callout5m.isUp ? "UP" : "DOWN"} · {callout5m.symbol}
                    </strong>
                  </div>
                  <div className="cal-tabular" style={{ fontSize: 10, color: "#8B93A1" }}>
                    {callout5m.entryOddsUsd
                      ? `Entry ${Math.round(callout5m.entryOddsUsd * 100)}¢ · Jupiter 5m`
                      : "Jupiter 5m round"}
                  </div>
                </div>
              </div>
              <div style={{ display: "flex", gap: 4, flexShrink: 0 }}>
                <button
                  type="button"
                  className="cal-pill-btn cal-btn-primary"
                  style={{ height: 25, padding: "0 9px", fontSize: 10 }}
                  onClick={() =>
                    onExpandAndPredict({ symbol: callout5m.symbol, isUp: callout5m.isUp })
                  }
                >
                  Tail
                </button>
                <button
                  type="button"
                  className="cal-lg-chip"
                  style={{ height: 25, padding: "0 8px", fontSize: 10 }}
                  onClick={() =>
                    onExpandAndPredict({ symbol: callout5m.symbol, isUp: !callout5m.isUp })
                  }
                >
                  Fade
                </button>
              </div>
            </div>
          ) : callout ? (
            <div
              className="cal-lg-card"
              style={{
                padding: "7px 9px 7px 8px",
                borderRadius: 13,
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                <span
                  style={{
                    width: 3,
                    height: 24,
                    borderRadius: 999,
                    background: callout.isLong ? "#C4F564" : "#FF766B",
                    boxShadow: callout.isLong
                      ? "0 0 10px rgba(196,245,100,0.75)"
                      : "0 0 10px rgba(255,118,107,0.75)",
                    flexShrink: 0,
                  }}
                />
                <div style={{ minWidth: 0, fontSize: 11, lineHeight: 1.3 }}>
                  <div style={{ whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                    <strong>
                      {roomParticipantDisplayLabel(
                        room?.participants.find((p) => p.id === callout.participantId),
                        callout.participantId,
                      )}
                    </strong>{" "}
                    <strong style={{ color: callout.isLong ? "#C4F564" : "#FF766B" }}>
                      {callout.isLong ? "LONG" : "SHORT"} {callout.marketSymbol || symbol}
                      {callout.leverage ? ` ${callout.leverage}×` : ""}
                    </strong>
                  </div>
                  <div className="cal-tabular" style={{ fontSize: 10, color: "#8B93A1" }}>
                    @ {formatPrice(callout.price)}
                    {callout.pnlPercent !== undefined
                      ? ` · ${formatSignedPercent(callout.pnlPercent)}`
                      : ""}
                  </div>
                </div>
              </div>
              <button
                type="button"
                className="cal-pill-btn cal-btn-primary"
                style={{ height: 26, padding: "0 11px", fontSize: 11, flexShrink: 0 }}
                onClick={() =>
                  onExpandAndMirror({
                    symbol: callout.marketSymbol || symbol,
                    isLong: callout.isLong,
                    leverage: callout.leverage,
                  })
                }
              >
                Mirror
              </button>
            </div>
          ) : latestSetup && room ? (
            (() => {
              const isLong = latestSetup.targetPrice >= latestSetup.entryPrice;
              const risk = Math.abs(latestSetup.entryPrice - latestSetup.stopPrice);
              const rr =
                risk > 1e-9
                  ? (Math.abs(latestSetup.targetPrice - latestSetup.entryPrice) / risk).toFixed(1)
                  : "—";
              return (
                <div
                  className="cal-lg-card"
                  style={{
                    padding: "7px 9px",
                    borderRadius: 13,
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                    fontSize: 11,
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: 7, minWidth: 0 }}>
                    <RoomAvatarStack
                      participants={room.participants}
                      activeSpeakerId={voice.activeSpeakerId}
                      size={20}
                    />
                    <span className="cal-tabular" style={{ whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                      <strong style={{ color: isLong ? "#C4F564" : "#FF766B" }}>
                        {isLong ? "LONG" : "SHORT"} {rr}R
                      </strong>{" "}
                      <span style={{ color: "#8B93A1" }}>@ {formatPrice(latestSetup.entryPrice)}</span>
                    </span>
                  </div>
                  <button
                    type="button"
                    className="cal-pill-btn cal-btn-primary"
                    style={{ height: 25, padding: "0 10px", fontSize: 11, flexShrink: 0 }}
                    onClick={() =>
                      onExpandAndMirror({
                        symbol: room.marketSymbol,
                        isLong,
                      })
                    }
                  >
                    Mirror
                  </button>
                </div>
              );
            })()
          ) : highlightPosition && room ? (
            (() => {
              const owner = room.participants.find((p) => p.id === highlightPosition.participantId);
              const roe =
                markPrice > 0
                  ? computePositionRoePercent(highlightPosition, markPrice)
                  : highlightPosition.roePercent ?? null;
              return (
                <div
                  className="cal-lg-card"
                  style={{
                    padding: "7px 9px",
                    borderRadius: 13,
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                    fontSize: 11,
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: 7, minWidth: 0 }}>
                    <RoomAvatarStack
                      participants={room.participants}
                      activeSpeakerId={voice.activeSpeakerId}
                      size={20}
                    />
                    <span className="cal-tabular" style={{ whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                      <strong>
                        {highlightPosition.isSelf
                          ? "You"
                          : roomParticipantDisplayLabel(owner, highlightPosition.participantId)}
                      </strong>{" "}
                      <span style={{ color: highlightPosition.isLong ? "#C4F564" : "#FF766B", fontWeight: 700 }}>
                        {highlightPosition.isLong ? "L" : "S"} {highlightPosition.leverage}×
                      </span>
                      {roe !== null && (
                        <strong style={{ color: roe >= 0 ? "#C4F564" : "#FF766B", marginLeft: 5 }}>
                          {formatSignedPercent(roe)}
                        </strong>
                      )}
                    </span>
                  </div>
                  {!highlightPosition.isSelf ? (
                    <button
                      type="button"
                      className="cal-lg-chip"
                      style={{ height: 24, padding: "0 9px", fontSize: 10, flexShrink: 0 }}
                      onClick={() =>
                        onExpandAndMirror({
                          symbol: room.marketSymbol,
                          isLong: highlightPosition.isLong,
                          leverage: highlightPosition.leverage,
                        })
                      }
                    >
                      Mirror
                    </button>
                  ) : (
                    onFocusPhoenixTab && (
                      <button
                        type="button"
                        className="cal-btn-ghost"
                        style={{ padding: "2px 4px", fontSize: 10, color: "#64D9E7", display: "inline-flex", alignItems: "center", gap: 3 }}
                        onClick={() => onFocusPhoenixTab(symbol)}
                      >
                        Phoenix
                        <ExternalLink size={10} />
                      </button>
                    )
                  )}
                </div>
              );
            })()
          ) : (
            <div
              className="cal-lg-card"
              style={{
                padding: "7px 9px",
                borderRadius: 13,
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
                fontSize: 11,
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: 7, minWidth: 0 }}>
                {room && (
                  <RoomAvatarStack
                    participants={room.participants}
                    activeSpeakerId={voice.activeSpeakerId}
                    size={20}
                  />
                )}
                <span style={{ color: "#A5AEBB", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                  {room ? (
                    <>
                      <strong className="cal-tabular" style={{ color: "#F5F7FA" }}>
                        {room.roomId}
                      </strong>
                      {" · "}
                      {activeSpeaker
                        ? `${roomParticipantDisplayLabel(activeSpeaker, activeSpeaker.id)} speaking`
                        : `${Math.max(1, room.participants.length)} ${
                            room.participants.length === 1 ? "trader" : "traders"
                          }`}
                    </>
                  ) : (
                    "Calovan Live"
                  )}
                </span>
              </div>
              {onFocusPhoenixTab && (
                <button
                  type="button"
                  className="cal-btn-ghost"
                  style={{
                    padding: "2px 4px",
                    fontSize: 10,
                    fontWeight: 600,
                    color: "#64D9E7",
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 3,
                    flexShrink: 0,
                  }}
                  onClick={() => onFocusPhoenixTab(symbol)}
                >
                  <span>Phoenix</span>
                  <ExternalLink size={10} />
                </button>
              )}
            </div>
          )}
        </div>
      </GlassSurface>
    </div>
  );
};
