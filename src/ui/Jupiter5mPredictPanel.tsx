import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  ArrowDownRight,
  ArrowUpRight,
  Clock,
  ExternalLink,
  RefreshCw,
  ShieldCheck,
  Zap,
} from "lucide-react";
import { resolveJupiterExecutionRoute } from "../background/hybridExecutionPolicy";
import type {
  BackgroundResponse,
  JupiterBetSubmissionResult,
  UiToBackgroundMessage,
} from "../shared/extensionMessages";
import { formatPrice } from "../shared/identicon";
import { normalizeBaseSymbol } from "../shared/roomReducer";
import type { PipWalletStatusSnapshot } from "../shared/roomTypes";
import {
  JUPITER_MIN_DEPOSIT_USD,
  type Jupiter5mRound,
  type JupiterOpenPosition,
  type JupiterOrderQuote,
} from "../venues/jupiter/jupiterPredictionApi";
import { AssetIcon } from "./AssetIcon";

interface Jupiter5mPredictPanelProps {
  activeSymbol: string;
  walletAddress: string;
  pipWallet: PipWalletStatusSnapshot;
  onOpenWalletSetup?: () => void;
  onSelectSymbol?: (symbol: string) => void;
  onSendMessage: (msg: UiToBackgroundMessage) => Promise<BackgroundResponse | undefined> | Promise<unknown> | void;
}

const STAKE_PRESETS = [5, 10, 25, 50];

function formatCountdown(remainingSec: number): string {
  const s = Math.max(0, Math.floor(remainingSec));
  const mins = Math.floor(s / 60);
  const secs = s % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

function formatCents(priceUsd: number): string {
  if (!Number.isFinite(priceUsd) || priceUsd <= 0) return "—";
  return `${Math.round(priceUsd * 100)}¢`;
}

export const Jupiter5mPredictPanel: React.FC<Jupiter5mPredictPanelProps> = ({
  activeSymbol,
  walletAddress,
  pipWallet,
  onOpenWalletSetup,
  onSelectSymbol,
  onSendMessage,
}) => {
  const [rounds, setRounds] = useState<Jupiter5mRound[]>([]);
  const [selectedSymbol, setSelectedSymbol] = useState(
    () => normalizeBaseSymbol(activeSymbol) || "SOL",
  );
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [nowSec, setNowSec] = useState(() => Math.floor(Date.now() / 1000));

  const [side, setSide] = useState<"up" | "down">("up");
  const [stakeDraft, setStakeDraft] = useState("10");
  const [quote, setQuote] = useState<JupiterOrderQuote | null>(null);
  const [quoting, setQuoting] = useState(false);
  const [placing, setPlacing] = useState(false);
  const [betFeedback, setBetFeedback] = useState<JupiterBetSubmissionResult | null>(null);
  const [betError, setBetError] = useState<string | null>(null);
  const [positions, setPositions] = useState<JupiterOpenPosition[]>([]);

  const loadRounds = useCallback(async () => {
    try {
      const res = (await onSendMessage({
        type: "JUPITER_FETCH_5M_ROUNDS",
      })) as BackgroundResponse | undefined;
      if (res?.ok && res.jupiterRounds) {
        setRounds(res.jupiterRounds);
        setError(null);
      } else if (res && !res.ok) {
        setError(res.error);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load Jupiter 5m rounds.");
    } finally {
      setLoading(false);
    }
  }, [onSendMessage]);

  const loadPositions = useCallback(async () => {
    if (!walletAddress.trim() && !pipWallet.publicKey) {
      setPositions([]);
      return;
    }
    try {
      const res = (await onSendMessage({
        type: "JUPITER_FETCH_POSITIONS",
        ownerPubkey: walletAddress || undefined,
      })) as BackgroundResponse | undefined;
      if (res?.ok && res.jupiterPositions) {
        setPositions(res.jupiterPositions);
      }
    } catch {}
  }, [walletAddress, pipWallet.publicKey, onSendMessage]);

  // Initial load + 4s live odds polling
  useEffect(() => {
    void loadRounds();
    const poll = window.setInterval(() => {
      void loadRounds();
    }, 4_000);
    return () => window.clearInterval(poll);
  }, [loadRounds]);

  // Live 1s countdown clock
  useEffect(() => {
    const t = window.setInterval(() => {
      setNowSec(Math.floor(Date.now() / 1000));
    }, 1_000);
    return () => window.clearInterval(t);
  }, []);

  useEffect(() => {
    void loadPositions();
  }, [loadPositions]);

  // Sync symbol when parent switches markets if Jupiter has a 5m round for it
  useEffect(() => {
    const norm = normalizeBaseSymbol(activeSymbol);
    if (norm && rounds.some((r) => r.symbol === norm)) {
      setSelectedSymbol(norm);
    }
  }, [activeSymbol, rounds]);

  const activeRound = useMemo(() => {
    const direct = rounds.find((r) => r.symbol === selectedSymbol);
    return direct ?? rounds[0] ?? null;
  }, [rounds, selectedSymbol]);

  const remainingSec = activeRound ? Math.max(0, activeRound.closeTimeSec - nowSec) : 0;
  const elapsedPct = activeRound
    ? Math.max(
        0,
        Math.min(100, ((nowSec - activeRound.beginAtSec) / Math.max(1, activeRound.durationSec)) * 100),
      )
    : 0;

  // Trigger an immediate refresh when a 5m round expires so the next window rolls in seamlessly
  useEffect(() => {
    if (activeRound && remainingSec === 0) {
      const timer = window.setTimeout(() => void loadRounds(), 1_200);
      return () => window.clearTimeout(timer);
    }
  }, [activeRound, remainingSec, loadRounds]);

  const parsedStake = Number(stakeDraft);
  const validStake = Number.isFinite(parsedStake) && parsedStake >= JUPITER_MIN_DEPOSIT_USD;
  const jupRouteDecision = useMemo(
    () =>
      resolveJupiterExecutionRoute(
        pipWallet,
        validStake ? parsedStake : JUPITER_MIN_DEPOSIT_USD,
      ),
    [pipWallet, validStake, parsedStake],
  );
  const isJupOption2 = jupRouteDecision.route === "option2_local";
  const selectedMarketId = activeRound
    ? side === "up"
      ? activeRound.upMarketId
      : activeRound.downMarketId
    : "";

  // Fetch live Jupiter quote whenever market, side, or stake changes (debounced 250ms)
  useEffect(() => {
    if (!selectedMarketId || !validStake) {
      setQuote(null);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      setQuoting(true);
      void Promise.resolve(
        onSendMessage({
          type: "JUPITER_QUOTE_5M_ORDER",
          marketId: selectedMarketId,
          depositUsd: parsedStake,
        }),
      )
        .then((res) => {
          if (cancelled) return;
          const typed = res as BackgroundResponse | undefined;
          if (typed?.ok && typed.jupiterQuote) {
            setQuote(typed.jupiterQuote);
          }
        })
        .finally(() => {
          if (!cancelled) setQuoting(false);
        });
    }, 260);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [selectedMarketId, parsedStake, validStake, onSendMessage]);

  const handlePlaceBet = async () => {
    if (!activeRound || !selectedMarketId || !validStake || placing) return;
    setPlacing(true);
    setBetError(null);
    setBetFeedback(null);
    try {
      const res = (await onSendMessage({
        type: "JUPITER_PLACE_5M_BET",
        marketId: selectedMarketId,
        symbol: activeRound.symbol,
        isUp: side === "up",
        depositUsd: parsedStake,
        jupiterUrl: activeRound.jupiterUrl,
      })) as BackgroundResponse | undefined;
      if (res?.ok && res.jupiterBet) {
        setBetFeedback(res.jupiterBet);
        if (res.jupiterBet.status === "submitted") {
          void loadPositions();
        }
      } else if (res && !res.ok) {
        setBetError(res.error);
      } else {
        setBetError("Could not reach Jupiter Prediction API.");
      }
    } catch (err) {
      setBetError(err instanceof Error ? err.message : "Failed to submit Jupiter 5m bet.");
    } finally {
      setPlacing(false);
    }
  };

  const upPct = activeRound
    ? Math.max(
        5,
        Math.min(
          95,
          activeRound.upPriceUsd + activeRound.downPriceUsd > 0
            ? Math.round(
                (activeRound.upPriceUsd / (activeRound.upPriceUsd + activeRound.downPriceUsd)) *
                  100,
              )
            : 50,
        ),
      )
    : 50;

  const accentColor = side === "up" ? "#C4F564" : "#FF766B";

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      {/* Asset Pills + Refresh */}
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
        <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
          {rounds.map((r) => {
            const active = activeRound?.symbol === r.symbol;
            return (
              <button
                key={r.eventId}
                type="button"
                onClick={() => {
                  setSelectedSymbol(r.symbol);
                  setBetFeedback(null);
                  setBetError(null);
                  onSelectSymbol?.(r.symbol);
                }}
                style={{
                  height: 24,
                  padding: "0 9px 0 5px",
                  borderRadius: 999,
                  border: `1px solid ${active ? "#C4F564" : "#242424"}`,
                  background: active ? "rgba(196, 245, 100, 0.14)" : "#121212",
                  color: active ? "#C4F564" : "#A3A3A3",
                  fontSize: 11,
                  fontWeight: 700,
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 5,
                }}
              >
                <AssetIcon symbol={r.symbol} size={14} />
                <span>{r.symbol}</span>
              </button>
            );
          })}
        </div>
        <button
          type="button"
          className="cal-btn-ghost"
          title="Refresh Jupiter 5m rounds"
          onClick={() => void loadRounds()}
          style={{ padding: 4 }}
        >
          <RefreshCw size={12} />
        </button>
      </div>

      {error && (
        <div
          style={{
            padding: "8px 10px",
            borderRadius: 10,
            border: "1px solid #FF766B",
            background: "rgba(255,118,107,0.08)",
            color: "#FF766B",
            fontSize: 11,
          }}
        >
          {error}
        </div>
      )}

      {loading && !activeRound ? (
        <div
          className="cal-card"
          style={{ padding: 20, textAlign: "center", fontSize: 12, color: "#8B8D89" }}
        >
          Loading live Jupiter 5-minute rounds…
        </div>
      ) : !activeRound ? (
        <div
          className="cal-card"
          style={{ padding: 16, textAlign: "center", fontSize: 12, color: "#8B8D89" }}
        >
          No open 5-minute crypto rounds found right now. Polling Jupiter…
        </div>
      ) : (
        <>
          {/* Live 5m Round Header + Countdown Bar */}
          <div
            className="cal-card"
            style={{
              padding: "10px 12px",
              background: "#0D0D0D",
              borderColor: "#1F1F1F",
              display: "flex",
              flexDirection: "column",
              gap: 8,
            }}
          >
            <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 8 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                <AssetIcon symbol={activeRound.symbol} size={24} />
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontSize: 10, color: "#64D9E7", fontWeight: 700, letterSpacing: "0.04em" }}>
                    JUPITER 5M PREDICTION
                  </div>
                  <div style={{ fontSize: 12, fontWeight: 600, marginTop: 2, lineHeight: 1.3 }}>
                    {activeRound.title}
                  </div>
                </div>
              </div>
              <div
                className="cal-tabular"
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 4,
                  padding: "3px 8px",
                  borderRadius: 999,
                  background: remainingSec <= 45 ? "rgba(255,118,107,0.16)" : "rgba(196,245,100,0.12)",
                  border: `1px solid ${remainingSec <= 45 ? "#FF766B" : "rgba(196,245,100,0.35)"}`,
                  color: remainingSec <= 45 ? "#FF766B" : "#C4F564",
                  fontSize: 11,
                  fontWeight: 700,
                  flexShrink: 0,
                }}
              >
                <Clock size={11} />
                {formatCountdown(remainingSec)}
              </div>
            </div>

            {/* Round elapsed bar */}
            <div style={{ height: 4, borderRadius: 999, background: "#1B1B1B", overflow: "hidden" }}>
              <div
                style={{
                  width: `${elapsedPct}%`,
                  height: "100%",
                  background: remainingSec <= 45 ? "#FF766B" : "#64D9E7",
                  transition: "width 0.8s linear",
                }}
              />
            </div>

            {/* Split UP / DOWN Probability Bar */}
            <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
              <div
                className="cal-tabular"
                style={{ display: "flex", justifyContent: "space-between", fontSize: 10, color: "#A3A3A3" }}
              >
                <span style={{ color: "#C4F564", fontWeight: 600 }}>UP {upPct}%</span>
                <span>Vol {formatPrice(activeRound.volumeUsd)}</span>
                <span style={{ color: "#FF766B", fontWeight: 600 }}>DOWN {100 - upPct}%</span>
              </div>
              <div style={{ display: "flex", height: 6, borderRadius: 999, overflow: "hidden", gap: 2 }}>
                <div style={{ width: `${upPct}%`, background: "#C4F564" }} />
                <div style={{ width: `${100 - upPct}%`, background: "#FF766B" }} />
              </div>
            </div>

            {/* UP vs DOWN Selectable Outcome Cards */}
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
              <button
                type="button"
                onClick={() => setSide("up")}
                style={{
                  padding: "10px 10px",
                  borderRadius: 12,
                  border: `1px solid ${side === "up" ? "#C4F564" : "#242424"}`,
                  background: side === "up" ? "rgba(196, 245, 100, 0.14)" : "#141414",
                  color: "#F5F5F5",
                  textAlign: "left",
                  display: "flex",
                  flexDirection: "column",
                  gap: 4,
                }}
              >
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                  <span style={{ color: "#C4F564", fontWeight: 700, fontSize: 12, display: "inline-flex", alignItems: "center", gap: 3 }}>
                    <ArrowUpRight size={14} />
                    UP
                  </span>
                  <span className="cal-tabular" style={{ fontSize: 11, color: "#C4F564", fontWeight: 700 }}>
                    {activeRound.upMultiplier ? `${activeRound.upMultiplier.toFixed(2)}x` : "—"}
                  </span>
                </div>
                <div className="cal-tabular" style={{ fontSize: 18, fontWeight: 700 }}>
                  {formatCents(activeRound.upPriceUsd)}
                </div>
              </button>

              <button
                type="button"
                onClick={() => setSide("down")}
                style={{
                  padding: "10px 10px",
                  borderRadius: 12,
                  border: `1px solid ${side === "down" ? "#FF766B" : "#242424"}`,
                  background: side === "down" ? "rgba(255, 118, 107, 0.14)" : "#141414",
                  color: "#F5F5F5",
                  textAlign: "left",
                  display: "flex",
                  flexDirection: "column",
                  gap: 4,
                }}
              >
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                  <span style={{ color: "#FF766B", fontWeight: 700, fontSize: 12, display: "inline-flex", alignItems: "center", gap: 3 }}>
                    <ArrowDownRight size={14} />
                    DOWN
                  </span>
                  <span className="cal-tabular" style={{ fontSize: 11, color: "#FF766B", fontWeight: 700 }}>
                    {activeRound.downMultiplier ? `${activeRound.downMultiplier.toFixed(2)}x` : "—"}
                  </span>
                </div>
                <div className="cal-tabular" style={{ fontSize: 18, fontWeight: 700 }}>
                  {formatCents(activeRound.downPriceUsd)}
                </div>
              </button>
            </div>

            {/* Stake Presets + Custom USDC Input */}
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", fontSize: 10, color: "#8B8D89" }}>
                <span>Stake (USDC · min ${JUPITER_MIN_DEPOSIT_USD})</span>
                <div style={{ display: "flex", gap: 4 }}>
                  {STAKE_PRESETS.map((amt) => (
                    <button
                      key={amt}
                      type="button"
                      onClick={() => setStakeDraft(String(amt))}
                      style={{
                        height: 20,
                        padding: "0 7px",
                        borderRadius: 6,
                        border: `1px solid ${Number(stakeDraft) === amt ? accentColor : "#262626"}`,
                        background: Number(stakeDraft) === amt ? "#1F1F1F" : "#121212",
                        color: Number(stakeDraft) === amt ? accentColor : "#A3A3A3",
                        fontSize: 10,
                        fontWeight: 600,
                      }}
                    >
                      ${amt}
                    </button>
                  ))}
                </div>
              </div>

              <input
                type="text"
                inputMode="decimal"
                className="cal-input cal-tabular"
                style={{ height: 34, fontSize: 13, padding: "0 10px" }}
                value={stakeDraft}
                onChange={(e) => setStakeDraft(e.target.value)}
                placeholder="10"
              />
            </div>

            {/* Live Jupiter Quote Summary */}
            <div
              className="cal-tabular"
              style={{
                padding: "7px 9px",
                borderRadius: 8,
                background: "#131313",
                border: "1px solid #1E1E1E",
                fontSize: 11,
                display: "flex",
                flexDirection: "column",
                gap: 3,
              }}
            >
              <div style={{ display: "flex", justifyContent: "space-between" }}>
                <span style={{ color: "#8B8D89" }}>Est. Win Payout</span>
                <strong style={{ color: accentColor }}>
                  {quoting
                    ? "Quoting…"
                    : quote && quote.payoutUsd > 0
                      ? `${formatPrice(quote.payoutUsd)} (${quote.multiplier ? `${quote.multiplier.toFixed(2)}x` : "—"})`
                      : "—"}
                </strong>
              </div>
              <div style={{ display: "flex", justifyContent: "space-between", fontSize: 10, color: "#8B8D89" }}>
                <span>
                  Shares: <strong style={{ color: "#D4D4D4" }}>{quote ? quote.contractsDecimal.toFixed(2) : "—"}</strong>
                </span>
                <span>
                  Avg: <strong style={{ color: "#D4D4D4" }}>{quote ? formatCents(quote.avgPriceUsd) : "—"}</strong>
                </span>
                <span>
                  Fee: <strong style={{ color: "#D4D4D4" }}>{quote ? formatPrice(quote.feeUsd) : "—"}</strong>
                </span>
              </div>
            </div>

            {/* Hybrid Execution Route Indicator */}
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 6,
                padding: "5px 8px",
                borderRadius: 8,
                background: "#131313",
                border: `1px solid ${isJupOption2 ? "rgba(196,245,100,0.3)" : "#222222"}`,
                fontSize: 10,
              }}
            >
              <button
                type="button"
                className="cal-btn-ghost"
                onClick={onOpenWalletSetup}
                title={jupRouteDecision.reason}
                style={{
                  padding: 0,
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 4,
                  fontSize: 10,
                  fontWeight: 700,
                  color: isJupOption2 ? "#C4F564" : "#64D9E7",
                }}
              >
                {isJupOption2 ? <Zap size={11} /> : <ShieldCheck size={11} />}
                {isJupOption2
                  ? `1-Click PiP Wallet ($${(pipWallet.usdcBalance ?? 0).toFixed(2)} USDC)`
                  : "Wallet Signer (Option 1)"}
              </button>
              {!isJupOption2 && onOpenWalletSetup && (
                <button
                  type="button"
                  className="cal-btn-ghost"
                  onClick={onOpenWalletSetup}
                  style={{ fontSize: 10, padding: "1px 4px", color: "#A3A3A3" }}
                >
                  {pipWallet.configured && !pipWallet.unlocked
                    ? "Unlock"
                    : pipWallet.configured
                      ? "Top up USDC →"
                      : "Enable 1-Click →"}
                </button>
              )}
            </div>

            {/* Place Bet CTA + Open on Jupiter Fallback */}
            <div style={{ display: "flex", gap: 6 }}>
              <button
                type="button"
                disabled={!validStake || placing || remainingSec <= 2}
                onClick={() => void handlePlaceBet()}
                style={{
                  flex: 1,
                  height: 38,
                  borderRadius: 999,
                  border: "none",
                  background: accentColor,
                  color: "#0A0A0A",
                  fontWeight: 700,
                  fontSize: 12,
                  opacity: !validStake || remainingSec <= 2 ? 0.5 : 1,
                }}
              >
                {placing
                  ? isJupOption2
                    ? "Executing 1-Click…"
                    : "Awaiting Wallet Sign…"
                  : remainingSec <= 2
                    ? "Rolling next 5m round…"
                    : isJupOption2
                      ? `⚡ ${side === "up" ? "UP" : "DOWN"} $${validStake ? parsedStake : JUPITER_MIN_DEPOSIT_USD} (1-Click)`
                      : `Bet ${side === "up" ? "UP" : "DOWN"} $${validStake ? parsedStake : JUPITER_MIN_DEPOSIT_USD} · Sign`}
              </button>
              <a
                href={activeRound.jupiterUrl}
                target="_blank"
                rel="noopener noreferrer"
                title="Open round on jup.ag"
                style={{
                  height: 38,
                  padding: "0 11px",
                  borderRadius: 999,
                  border: "1px solid #2A2A2A",
                  background: "#151515",
                  color: "#D4D4D4",
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                  textDecoration: "none",
                  fontSize: 11,
                  fontWeight: 600,
                  gap: 4,
                  flexShrink: 0,
                }}
              >
                <ExternalLink size={12} />
                Jup
              </a>
            </div>

            {/* Execution Feedback */}
            {betError && (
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
                {betError}
              </div>
            )}

            {betFeedback && (
              <div
                style={{
                  padding: "6px 8px",
                  borderRadius: 8,
                  background: "#131313",
                  border: `1px solid ${betFeedback.status === "submitted" ? "#C4F564" : "#F5B942"}`,
                  fontSize: 11,
                  display: "flex",
                  flexDirection: "column",
                  gap: 3,
                }}
              >
                <div
                  style={{
                    color: betFeedback.status === "submitted" ? "#C4F564" : "#F5B942",
                    fontWeight: 600,
                  }}
                >
                  {betFeedback.message}
                </div>
                {betFeedback.signature && (
                  <a
                    href={`https://solscan.io/tx/${encodeURIComponent(betFeedback.signature)}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    style={{ color: "#64D9E7", fontSize: 10 }}
                  >
                    View on Solscan ({betFeedback.signature.slice(0, 8)}…)
                  </a>
                )}
              </div>
            )}
          </div>

          {/* Active Jupiter Prediction Positions */}
          {positions.length > 0 && (
            <div
              className="cal-card"
              style={{
                padding: "8px 10px",
                background: "#0B0B0B",
                borderColor: "#1C1C1C",
                display: "flex",
                flexDirection: "column",
                gap: 5,
              }}
            >
              <div style={{ fontSize: 10, color: "#737373", fontWeight: 600 }}>
                YOUR JUPITER POSITIONS ({positions.length})
              </div>
              {positions.slice(0, 4).map((pos) => (
                <div
                  key={pos.id}
                  className="cal-tabular"
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                    fontSize: 11,
                  }}
                >
                  <div style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    <strong style={{ color: pos.outcomeLabel.toLowerCase() === "down" ? "#FF766B" : "#C4F564" }}>
                      {pos.outcomeLabel.toUpperCase()}
                    </strong>{" "}
                    <span style={{ color: "#D4D4D4" }}>{pos.eventTitle}</span>
                  </div>
                  <span style={{ flexShrink: 0, color: "#A3A3A3" }}>
                    {formatPrice(pos.currentValueUsd || pos.costUsd)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
};
