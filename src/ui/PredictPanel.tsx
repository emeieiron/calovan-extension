import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDownRight,
  ArrowLeft,
  ArrowUpRight,
  Check,
  CheckCircle2,
  Clock,
  Cpu,
  ExternalLink,
  Flame,
  Globe,
  Landmark,
  Search,
  Sparkles,
  Trophy,
  X,
  XCircle,
  Zap,
} from "lucide-react";
import {
  checkJupiterOrderGasReadiness,
  resolveJupiterExecutionRoute,
} from "../background/hybridExecutionPolicy";
import type { BackgroundResponse, UiToBackgroundMessage } from "../shared/extensionMessages";
import { formatCompactUsd, formatPrice } from "../shared/identicon";
import {
  formatIntentAmount,
  hasInsufficientFunds,
  resolvePredictAvailableBalance,
  sanitizeAmountInput,
} from "../shared/intentTradeMath";
import { normalizeBaseSymbol } from "../shared/roomReducer";
import type { PipWalletStatusSnapshot } from "../shared/roomTypes";
import { readStoredUsd, saveStoredUsd, STORAGE_JUPITER_AMOUNT_KEY } from "../shared/storageKeys";
import {
  buildJupiterOrder,
  fetchJupiterEvents,
  fetchJupiterTradingStatus,
  JUPITER_MIN_DEPOSIT_USD,
  type Jupiter5mRound,
  type JupiterEventCategory,
  type JupiterEventMarket,
  type JupiterOpenPosition,
  type JupiterOrderQuote,
  type JupiterPredictionEvent,
  type JupiterProfileSummary,
  type JupiterTradingStatus,
} from "../venues/jupiter/jupiterPredictionApi";
import { AssetIcon } from "./AssetIcon";
import { SlideToConfirm } from "./SlideToConfirm";
import {
  animated,
  AnimatedNumber,
  SpringOddsBar,
  SpringReceiptCard,
  SPRING_SHEET,
  SPRING_SNAPPY,
  to,
  useMotionImmediate,
  useSpring,
  useSprings,
  useTransition,
} from "./motion";

export type PredictViewMode = "5m" | JupiterEventCategory;

interface PredictReceipt {
  status: "pending" | "success" | "failed";
  title: string;
  subtitle?: string;
  signature?: string | null;
  routeLabel?: string;
}

interface PredictPanelProps {
  symbol: string;
  rounds: Jupiter5mRound[];
  loadingRounds: boolean;
  roundsError: string | null;
  walletAddress: string;
  pipWallet: PipWalletStatusSnapshot;
  surface?: "popup" | "sidepanel" | "pip" | "overlay";
  wide?: boolean;
  defaultCategory?: PredictViewMode;
  onSelectSymbol: (nextSymbol: string) => void;
  onRefreshRounds: () => void;
  onSendMessage: (
    msg: UiToBackgroundMessage,
  ) => Promise<BackgroundResponse | undefined> | Promise<unknown> | void;
}

const PREDICT_CATEGORIES: ReadonlyArray<{
  id: PredictViewMode;
  label: string;
}> = [
  { id: "5m", label: "5m" },
  { id: "trending", label: "News" },
  { id: "world", label: "World" },
  { id: "sports", label: "Sports" },
  { id: "macro", label: "Macro" },
  { id: "culture", label: "Culture" },
  { id: "tech", label: "Tech" },
];

function formatCountdown(remainingSec: number): string {
  const s = Math.max(0, Math.floor(remainingSec));
  const mins = Math.floor(s / 60);
  const secs = s % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

function formatCents(priceUsd: number): string {
  if (!Number.isFinite(priceUsd) || priceUsd <= 0) return "—";
  const c = Math.max(1, Math.min(99, Math.round(priceUsd * 100)));
  return `${c}¢`;
}

function formatShortDate(sec: number | null): string | null {
  if (!sec || !Number.isFinite(sec)) return null;
  try {
    return new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" }).format(
      new Date(sec * 1000),
    );
  } catch {
    return null;
  }
}

function categoryIcon(cat: string, size = 13): React.ReactNode {
  switch (cat) {
    case "sports":
      return <Trophy size={size} color="#64D9E7" />;
    case "politics":
    case "world":
      return <Globe size={size} color="#64D9E7" />;
    case "economics":
    case "finance":
    case "macro":
      return <Landmark size={size} color="#C4F564" />;
    case "tech":
      return <Cpu size={size} color="#64D9E7" />;
    case "culture":
      return <Sparkles size={size} color="#F5B942" />;
    default:
      return <Flame size={size} color="#64D9E7" />;
  }
}

const loadedEventThumbUrls = new Set<string>();

const EventThumb: React.FC<{
  imageUrl: string | null;
  category: string;
  size?: number;
  eager?: boolean;
}> = ({ imageUrl, category, size = 28, eager = false }) => {
  const [failed, setFailed] = useState(false);
  const [loaded, setLoaded] = useState<boolean>(() =>
    Boolean(imageUrl && loadedEventThumbUrls.has(imageUrl)),
  );
  const imgRef = useRef<HTMLImageElement | null>(null);

  useEffect(() => {
    setFailed(false);
    setLoaded(Boolean(imageUrl && loadedEventThumbUrls.has(imageUrl)));
  }, [imageUrl]);

  useEffect(() => {
    if (!imageUrl || loaded) return;
    const el = imgRef.current;
    if (el && el.complete && el.naturalWidth > 0) {
      loadedEventThumbUrls.add(imageUrl);
      setLoaded(true);
    }
  }, [imageUrl, loaded]);

  if (imageUrl && !failed) {
    return (
      <span
        className={!loaded ? "cal-shimmer" : undefined}
        style={{
          width: size,
          height: size,
          borderRadius: 8,
          overflow: "hidden",
          flexShrink: 0,
          display: "inline-block",
          border: "1px solid rgba(255,255,255,0.12)",
          background: loaded ? "rgba(255,255,255,0.05)" : undefined,
        }}
      >
        <img
          ref={imgRef}
          src={imageUrl}
          alt=""
          loading={eager ? "eager" : "lazy"}
          decoding="async"
          referrerPolicy="no-referrer"
          onLoad={() => {
            loadedEventThumbUrls.add(imageUrl);
            setLoaded(true);
          }}
          onError={() => setFailed(true)}
          style={{
            width: "100%",
            height: "100%",
            objectFit: "cover",
            display: "block",
            opacity: loaded ? 1 : 0,
            transition: "opacity 180ms ease",
          }}
        />
      </span>
    );
  }

  return (
    <div
      style={{
        width: size,
        height: size,
        borderRadius: 8,
        flexShrink: 0,
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        background: "rgba(100,217,231,0.1)",
        border: "1px solid rgba(100,217,231,0.22)",
      }}
    >
      {categoryIcon(category, Math.max(12, Math.round(size * 0.48)))}
    </div>
  );
};

const PredictEventCardList: React.FC<{
  events: JupiterPredictionEvent[];
  listKey: string;
  onOpenEvent: (ev: JupiterPredictionEvent, opts?: { marketId?: string; isYes?: boolean }) => void;
}> = ({ events, listKey, onOpenEvent }) => {
  const immediate = useMotionImmediate();
  const visible = events.slice(0, 12);
  const [springs] = useSprings(
    visible.length,
    (idx) => ({
      from: idx < 6 ? { opacity: 0, y: 10 } : { opacity: 1, y: 0 },
      to: { opacity: 1, y: 0 },
      delay: immediate || idx >= 6 ? 0 : idx * 24,
      reset: idx < 6,
      config: SPRING_SNAPPY,
      immediate,
    }),
    [listKey, visible.length],
  );

  return (
    <>
      {springs.map((anim, evIdx) => {
        const ev = visible[evIdx];
        if (!ev) return null;
        const closeLabel = formatShortDate(ev.closeTimeSec);
        const primaryMarket = ev.markets[0];
        return (
          <animated.div
            key={ev.eventId}
            className="cal-lg-card"
            style={{
              padding: "10px 11px",
              borderRadius: 15,
              display: "flex",
              flexDirection: "column",
              gap: 8,
              opacity: anim.opacity,
              transform: anim.y.to((y) => `translate3d(0, ${y}px, 0)`),
            }}
          >
            {/* Event Header */}
            <button
              type="button"
              onClick={() => onOpenEvent(ev)}
              style={{
                display: "flex",
                alignItems: "flex-start",
                gap: 9,
                width: "100%",
                border: "none",
                background: "transparent",
                padding: 0,
                textAlign: "left",
                cursor: "pointer",
              }}
            >
              <EventThumb
                imageUrl={ev.imageUrl}
                category={ev.category}
                size={28}
                eager={evIdx < 5}
              />
              <div style={{ flex: 1, minWidth: 0 }}>
                <div
                  style={{
                    fontSize: 12.5,
                    fontWeight: 600,
                    color: "#F5F7FA",
                    lineHeight: 1.3,
                    display: "-webkit-box",
                    WebkitLineClamp: 2,
                    WebkitBoxOrient: "vertical",
                    overflow: "hidden",
                  }}
                >
                  {ev.title}
                </div>
                <div
                  className="cal-tabular"
                  style={{
                    marginTop: 2,
                    fontSize: 10,
                    color: "#7C8594",
                    display: "flex",
                    alignItems: "center",
                    gap: 6,
                  }}
                >
                  {ev.volumeUsd > 0 && <span>{formatCompactUsd(ev.volumeUsd)} vol</span>}
                  {closeLabel && <span>· {closeLabel}</span>}
                  {!ev.isBinary && ev.totalOpenMarkets > 2 && (
                    <span>· {ev.totalOpenMarkets} outcomes</span>
                  )}
                </div>
              </div>
            </button>

            {/* Quick Outcome / YES-NO Action Row */}
            {ev.isBinary && primaryMarket ? (
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6 }}>
                <button
                  type="button"
                  onClick={() => onOpenEvent(ev, { marketId: primaryMarket.marketId, isYes: true })}
                  className="cal-tabular"
                  style={{
                    height: 28,
                    borderRadius: 10,
                    border: "1px solid rgba(196,245,100,0.3)",
                    background: "rgba(196,245,100,0.09)",
                    color: "#C4F564",
                    fontSize: 11.5,
                    fontWeight: 700,
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    padding: "0 10px",
                  }}
                >
                  <span>Yes</span>
                  <span>{formatCents(primaryMarket.yesPriceUsd)}</span>
                </button>
                <button
                  type="button"
                  onClick={() =>
                    onOpenEvent(ev, {
                      marketId: primaryMarket.marketId,
                      isYes: false,
                    })
                  }
                  className="cal-tabular"
                  style={{
                    height: 28,
                    borderRadius: 10,
                    border: "1px solid rgba(255,118,107,0.3)",
                    background: "rgba(255,118,107,0.09)",
                    color: "#FF766B",
                    fontSize: 11.5,
                    fontWeight: 700,
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    padding: "0 10px",
                  }}
                >
                  <span>No</span>
                  <span>{formatCents(primaryMarket.noPriceUsd)}</span>
                </button>
              </div>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                {ev.markets.slice(0, 2).map((m) => (
                  <div
                    key={m.marketId}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 8,
                      padding: "4px 6px 4px 8px",
                      borderRadius: 10,
                      background: "rgba(255,255,255,0.035)",
                      border: "1px solid rgba(255,255,255,0.06)",
                    }}
                  >
                    <button
                      type="button"
                      onClick={() => onOpenEvent(ev, { marketId: m.marketId, isYes: true })}
                      style={{
                        flex: 1,
                        minWidth: 0,
                        border: "none",
                        background: "transparent",
                        padding: 0,
                        textAlign: "left",
                        fontSize: 11.5,
                        fontWeight: 600,
                        color: "#D6DCE6",
                        whiteSpace: "nowrap",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                      }}
                    >
                      {m.title}
                    </button>
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 4,
                        flexShrink: 0,
                      }}
                    >
                      <button
                        type="button"
                        onClick={() => onOpenEvent(ev, { marketId: m.marketId, isYes: true })}
                        className="cal-tabular"
                        style={{
                          height: 22,
                          padding: "0 8px",
                          borderRadius: 7,
                          border: "1px solid rgba(196,245,100,0.28)",
                          background: "rgba(196,245,100,0.1)",
                          color: "#C4F564",
                          fontSize: 10.5,
                          fontWeight: 700,
                        }}
                      >
                        {formatCents(m.yesPriceUsd)}
                      </button>
                      <button
                        type="button"
                        onClick={() => onOpenEvent(ev, { marketId: m.marketId, isYes: false })}
                        className="cal-tabular"
                        style={{
                          height: 22,
                          padding: "0 7px",
                          borderRadius: 7,
                          border: "1px solid rgba(255,118,107,0.26)",
                          background: "rgba(255,118,107,0.08)",
                          color: "#FF766B",
                          fontSize: 10.5,
                          fontWeight: 700,
                        }}
                      >
                        No
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </animated.div>
        );
      })}
    </>
  );
};

/**
 * Dedicated Liquid Glass Jupiter Predictions tab.
 * Unifies fast 5-minute crypto rounds (`5m`) with real-world event markets
 * (`News`, `World`, `Sports`, `Macro`, `Culture`, `Tech`, plus inline search)
 * without cluttering the 404px shell.
 */
export const PredictPanel: React.FC<PredictPanelProps> = ({
  symbol,
  rounds,
  loadingRounds,
  roundsError,
  walletAddress,
  pipWallet,
  surface = "popup",
  wide = false,
  defaultCategory = "5m",
  onSelectSymbol,
  onRefreshRounds,
  onSendMessage,
}) => {
  const [category, setCategory] = useState<PredictViewMode>(defaultCategory);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  // 5m state
  const [isUp, setIsUp] = useState(true);
  const [nowSec, setNowSec] = useState(() => Math.floor(Date.now() / 1000));

  // Real-world events state (News, World, Sports, Macro, Culture, Tech, Search)
  const [events, setEvents] = useState<JupiterPredictionEvent[]>([]);
  const [loadingEvents, setLoadingEvents] = useState(defaultCategory !== "5m");
  const [eventsError, setEventsError] = useState<string | null>(null);
  const [selectedEvent, setSelectedEvent] = useState<JupiterPredictionEvent | null>(null);
  const [selectedMarketId, setSelectedMarketId] = useState<string>("");
  const [eventIsYes, setEventIsYes] = useState(true);
  const eventsCacheRef = useRef<Map<string, JupiterPredictionEvent[]>>(new Map());
  const eventsReqIdRef = useRef(0);

  // Shared stake / quote / execution state
  const [amountText, setAmountText] = useState(() => formatIntentAmount(10));
  const [amountFocused, setAmountFocused] = useState(false);
  const amountInputRef = useRef<HTMLInputElement | null>(null);
  const stakeDirtyRef = useRef(false);

  useEffect(() => {
    let active = true;
    void readStoredUsd(STORAGE_JUPITER_AMOUNT_KEY, JUPITER_MIN_DEPOSIT_USD).then((saved) => {
      if (active && saved !== null && !stakeDirtyRef.current) {
        setAmountText(formatIntentAmount(saved));
      }
    });
    return () => {
      active = false;
    };
  }, []);
  const [quote, setQuote] = useState<JupiterOrderQuote | null>(null);
  const [positions, setPositions] = useState<JupiterOpenPosition[]>([]);
  const [profile, setProfile] = useState<JupiterProfileSummary | null>(null);
  const [tradingStatus, setTradingStatus] = useState<JupiterTradingStatus | null>(null);
  const [claimingId, setClaimingId] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [receipt, setReceipt] = useState<PredictReceipt | null>(null);
  const [attemptedInsufficient, setAttemptedInsufficient] = useState(false);
  const [walletUsdcBalance, setWalletUsdcBalance] = useState<number | null>(null);
  const [walletSolBalance, setWalletSolBalance] = useState<number | null>(null);

  // 1-second countdown ticker (only needed for 5m)
  useEffect(() => {
    if (category !== "5m" || searchOpen) return;
    const id = window.setInterval(() => setNowSec(Math.floor(Date.now() / 1000)), 1_000);
    return () => window.clearInterval(id);
  }, [category, searchOpen]);

  const activeRound = useMemo(() => {
    const norm = normalizeBaseSymbol(symbol);
    return rounds.find((r) => normalizeBaseSymbol(r.symbol) === norm) ?? rounds[0] ?? null;
  }, [rounds, symbol]);

  const remainingSec = activeRound ? Math.max(0, activeRound.closeTimeSec - nowSec) : 0;

  // Trigger fresh round fetch when 5m countdown crosses 0
  useEffect(() => {
    if (category === "5m" && !searchOpen && activeRound && remainingSec === 0) {
      const t = window.setTimeout(() => onRefreshRounds(), 1_200);
      return () => window.clearTimeout(t);
    }
  }, [category, searchOpen, activeRound, remainingSec, onRefreshRounds]);

  // Fetch real-world Jupiter events for active category or search query
  const loadEvents = useCallback(
    async (opts: { cat: JupiterEventCategory; query?: string; force?: boolean }) => {
      const cleanQ = opts.query?.trim() ?? "";
      const cacheKey = cleanQ ? `q:${cleanQ.toLowerCase()}` : `c:${opts.cat}`;
      const reqId = ++eventsReqIdRef.current;
      if (!opts.force) {
        const cached = eventsCacheRef.current.get(cacheKey);
        if (cached) {
          setEvents(cached);
          setEventsError(null);
          setLoadingEvents(false);
          return;
        }
        // Clear previous category's list so exact-shape shimmers show immediately while loading
        setEvents([]);
      }
      setLoadingEvents(true);
      setEventsError(null);
      try {
        const res = (await onSendMessage({
          type: "JUPITER_FETCH_EVENTS",
          category: opts.cat,
          query: cleanQ || undefined,
        })) as BackgroundResponse | undefined;
        if (eventsReqIdRef.current !== reqId) return;

        let list: JupiterPredictionEvent[] | null = null;
        if (res?.ok && res.jupiterEvents) {
          list = res.jupiterEvents;
        } else if (!res) {
          list = await fetchJupiterEvents({
            category: opts.cat,
            query: cleanQ || undefined,
          });
          if (eventsReqIdRef.current !== reqId) return;
        } else if (!res.ok) {
          setEventsError(res.error);
        }

        if (list) {
          eventsCacheRef.current.set(cacheKey, list);
          setEvents(list);
          setEventsError(null);
        }
      } catch (err) {
        if (eventsReqIdRef.current !== reqId) return;
        setEventsError(err instanceof Error ? err.message : "Could not load Jupiter events.");
      } finally {
        if (eventsReqIdRef.current === reqId) {
          setLoadingEvents(false);
        }
      }
    },
    [onSendMessage],
  );

  const isEventBrowseMode = searchOpen ? searchQuery.trim().length > 0 : category !== "5m";

  useEffect(() => {
    if (searchOpen) {
      const trimmed = searchQuery.trim();
      if (trimmed.length < 2) return;
      const timer = window.setTimeout(() => {
        void loadEvents({ cat: "trending", query: trimmed });
      }, 320);
      return () => window.clearTimeout(timer);
    }
    if (category !== "5m") {
      void loadEvents({ cat: category });
    }
  }, [category, searchOpen, searchQuery, loadEvents]);

  const activeEventMarket: JupiterEventMarket | null = useMemo(() => {
    if (!selectedEvent) return null;
    return (
      selectedEvent.markets.find((m) => m.marketId === selectedMarketId) ??
      selectedEvent.markets[0] ??
      null
    );
  }, [selectedEvent, selectedMarketId]);

  const parsedAmount = Number(amountText);
  const validAmount = Number.isFinite(parsedAmount) && parsedAmount >= JUPITER_MIN_DEPOSIT_USD;

  // Determine the currently active tradeable market (either 5m round OR focused real-world event)
  const isEventTicket = Boolean(selectedEvent && activeEventMarket);
  const activeMarketId = isEventTicket
    ? (activeEventMarket?.marketId ?? "")
    : category === "5m" && !searchOpen && activeRound
      ? isUp
        ? activeRound.upMarketId
        : activeRound.downMarketId
      : "";
  const activeOrderIsYes = isEventTicket ? eventIsYes : true;

  // Debounced live Jupiter quote for active ticket
  useEffect(() => {
    if (!activeMarketId || !validAmount) {
      setQuote(null);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void Promise.resolve(
        onSendMessage({
          type: "JUPITER_QUOTE_5M_ORDER",
          marketId: activeMarketId,
          isYes: activeOrderIsYes,
          depositUsd: parsedAmount,
        }),
      )
        .then(async (res) => {
          if (cancelled) return;
          const typed = res as BackgroundResponse | undefined;
          if (typed?.ok && typed.jupiterQuote) {
            setQuote(typed.jupiterQuote);
          } else if (!typed) {
            const direct = await buildJupiterOrder({
              marketId: activeMarketId,
              isYes: activeOrderIsYes,
              depositUsd: parsedAmount,
            }).catch(() => null);
            if (!cancelled && direct) setQuote(direct.quote);
          }
        })
        .catch(() => {});
    }, 240);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [activeMarketId, activeOrderIsYes, parsedAmount, validAmount, onSendMessage]);

  // Load open & claimable Jupiter positions (only shown when non-empty)
  const loadPositions = useCallback(async () => {
    const hasOwner = Boolean(walletAddress.trim()) || pipWallet.configured;
    if (!hasOwner) {
      setPositions([]);
      return;
    }
    try {
      const res = (await onSendMessage({
        type: "JUPITER_FETCH_POSITIONS",
      })) as BackgroundResponse | undefined;
      if (res?.ok && res.jupiterPositions) {
        setPositions(res.jupiterPositions);
      }
    } catch {}
  }, [walletAddress, pipWallet.configured, onSendMessage]);

  useEffect(() => {
    void loadPositions();
  }, [loadPositions]);

  // Load Jupiter profile summary (shown cleanly only when user has prior history)
  const loadProfile = useCallback(async () => {
    const hasOwner = Boolean(walletAddress.trim()) || pipWallet.configured;
    if (!hasOwner) {
      setProfile(null);
      return;
    }
    try {
      const res = (await onSendMessage({
        type: "JUPITER_FETCH_PROFILE",
      })) as BackgroundResponse | undefined;
      if (res?.ok && res.jupiterProfile !== undefined) {
        setProfile(res.jupiterProfile);
      }
    } catch {}
  }, [walletAddress, pipWallet.configured, onSendMessage]);

  useEffect(() => {
    void loadProfile();
  }, [loadProfile]);

  // Check Jupiter Predictions trading / geo status upfront
  const loadTradingStatus = useCallback(async () => {
    try {
      const res = (await onSendMessage({
        type: "JUPITER_FETCH_TRADING_STATUS",
      })) as BackgroundResponse | undefined;
      if (res?.ok && res.jupiterTradingStatus) {
        setTradingStatus(res.jupiterTradingStatus);
      } else if (!res) {
        const direct = await fetchJupiterTradingStatus().catch(() => null);
        if (direct) setTradingStatus(direct);
      }
    } catch {}
  }, [onSendMessage]);

  useEffect(() => {
    void loadTradingStatus();
  }, [loadTradingStatus]);

  // Fetch main wallet & 1-Click USDC/SOL balances upfront so unfunded or 0-SOL accounts disable the slider immediately
  const loadPredictBalances = useCallback(
    async (forcePipRefresh = false) => {
      if (
        pipWallet.configured &&
        pipWallet.unlocked &&
        (forcePipRefresh || pipWallet.usdcBalance === null)
      ) {
        void Promise.resolve(onSendMessage({ type: "PIP_WALLET_REFRESH_STATUS" })).catch(() => {});
      }
      const cleanWallet = walletAddress.trim();
      if (!cleanWallet) {
        setWalletUsdcBalance(null);
        setWalletSolBalance(null);
        return;
      }
      try {
        const res = (await onSendMessage({
          type: "FETCH_WALLET_BALANCES",
          walletAddress: cleanWallet,
        })) as BackgroundResponse | undefined;
        if (res?.ok && res.walletBalances) {
          setWalletUsdcBalance(res.walletBalances.usdcBalance);
          setWalletSolBalance(res.walletBalances.solBalance);
        }
      } catch {}
    },
    [walletAddress, pipWallet.configured, pipWallet.unlocked, pipWallet.usdcBalance, onSendMessage],
  );

  useEffect(() => {
    void loadPredictBalances();
  }, [loadPredictBalances]);

  const routeDecision = useMemo(
    () =>
      resolveJupiterExecutionRoute(pipWallet, validAmount ? parsedAmount : JUPITER_MIN_DEPOSIT_USD),
    [pipWallet, validAmount, parsedAmount],
  );
  const isOneClick = routeDecision.route === "option2_local";

  const updateStake = (val: number) => {
    if (!Number.isFinite(val) || val <= 0) return;
    stakeDirtyRef.current = true;
    setAmountText(formatIntentAmount(val));
    saveStoredUsd(STORAGE_JUPITER_AMOUNT_KEY, val);
  };

  const handleStakeChange = (raw: string) => {
    stakeDirtyRef.current = true;
    const cleaned = sanitizeAmountInput(raw);
    setAmountText(cleaned);
    const num = Number(cleaned);
    if (Number.isFinite(num) && num >= JUPITER_MIN_DEPOSIT_USD) {
      saveStoredUsd(STORAGE_JUPITER_AMOUNT_KEY, num);
    }
  };

  const openEventTicket = (
    ev: JupiterPredictionEvent,
    opts?: { marketId?: string; isYes?: boolean },
  ) => {
    setSelectedEvent(ev);
    setSelectedMarketId(opts?.marketId ?? ev.markets[0]?.marketId ?? "");
    setEventIsYes(opts?.isYes ?? true);
    setQuote(null);
    setReceipt(null);
  };

  const knownPredictBalance = useMemo(
    () =>
      resolvePredictAvailableBalance({
        walletAddress,
        walletUsdcBalance,
        pipWalletConfigured: pipWallet.configured,
        pipWalletUnlocked: pipWallet.unlocked,
        pipWalletUsdcBalance: pipWallet.usdcBalance,
      }),
    [
      walletAddress,
      walletUsdcBalance,
      pipWallet.configured,
      pipWallet.unlocked,
      pipWallet.usdcBalance,
    ],
  );

  const insufficientFunds = useMemo(
    () => validAmount && hasInsufficientFunds(parsedAmount, knownPredictBalance),
    [validAmount, parsedAmount, knownPredictBalance],
  );

  const hasWallet = Boolean(walletAddress.trim()) || isOneClick;

  const gasReadiness = useMemo(
    () =>
      checkJupiterOrderGasReadiness(
        pipWallet,
        walletAddress,
        validAmount ? parsedAmount : JUPITER_MIN_DEPOSIT_USD,
        walletSolBalance,
      ),
    [pipWallet, walletAddress, validAmount, parsedAmount, walletSolBalance],
  );
  const gasBlocker = !insufficientFunds && !gasReadiness.ready ? gasReadiness.blocker : null;

  useEffect(() => {
    setAttemptedInsufficient(false);
  }, [amountText, activeMarketId, knownPredictBalance, insufficientFunds]);

  const validationError = useMemo(() => {
    if (tradingStatus && !tradingStatus.tradingActive) {
      return tradingStatus.reason || "Jupiter trading is temporarily paused.";
    }
    if (isEventTicket) {
      if (!activeEventMarket) return "Select an outcome to trade.";
    } else {
      if (!activeRound)
        return loadingRounds ? "Loading live 5m rounds…" : "No active 5m rounds right now.";
      if (remainingSec <= 2) return "Rolling into next 5m round…";
    }
    if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) return "Enter a USD stake.";
    if (parsedAmount < JUPITER_MIN_DEPOSIT_USD) {
      return `Min $${JUPITER_MIN_DEPOSIT_USD} USDC on Jupiter.`;
    }
    return null;
  }, [
    tradingStatus,
    isEventTicket,
    activeEventMarket,
    activeRound,
    loadingRounds,
    remainingSec,
    parsedAmount,
  ]);

  const executeClaim = async (pos: JupiterOpenPosition) => {
    if (claimingId || submitting || !pos.positionPubkey) return;
    setClaimingId(pos.id);
    const isSessionClaim = Boolean(
      pipWallet.configured && pipWallet.unlocked && pipWallet.publicKey === pos.ownerPubkey,
    );
    setReceipt({
      status: "pending",
      title: pos.payoutUsd > 0 ? `Claiming ${formatPrice(pos.payoutUsd)}…` : "Claiming payout…",
      subtitle: isSessionClaim ? "Signing via 1-Click key" : "Confirm in your browser wallet",
    });

    try {
      const res = (await onSendMessage({
        type: "JUPITER_CLAIM_POSITION",
        positionPubkey: pos.positionPubkey,
        ownerPubkey: pos.ownerPubkey,
        payoutUsd: pos.payoutUsd > 0 ? pos.payoutUsd : undefined,
      })) as BackgroundResponse | undefined;

      if (res?.ok && res.jupiterClaim) {
        const jc = res.jupiterClaim;
        setReceipt({
          status: "success",
          title: jc.payoutUsd ? `Claimed ${formatPrice(jc.payoutUsd)} USDC` : "Payout claimed",
          subtitle: `${pos.outcomeLabel} · ${pos.eventTitle}`,
          signature: jc.signature,
          routeLabel:
            jc.route === "option2_local" ? "⚡ Claimed with 1-Click" : "Signed via Wallet",
        });
        void loadPositions();
        void loadProfile();
        void loadPredictBalances(true);
      } else {
        setReceipt({
          status: "failed",
          title: "Claim not completed",
          subtitle: res && !res.ok ? res.error : "Could not claim Jupiter payout.",
        });
      }
    } catch (err) {
      setReceipt({
        status: "failed",
        title: "Claim not completed",
        subtitle: err instanceof Error ? err.message : "Unexpected error.",
      });
    } finally {
      setClaimingId(null);
    }
  };

  const executePrediction = async () => {
    if (!hasWallet || submitting || validationError || gasBlocker || !activeMarketId) return;
    if (insufficientFunds) {
      setAttemptedInsufficient(true);
      return;
    }
    setSubmitting(true);

    if (isEventTicket && selectedEvent && activeEventMarket) {
      const outcomeName = selectedEvent.isBinary ? selectedEvent.title : activeEventMarket.title;
      setReceipt({
        status: "pending",
        title: `Buying ${eventIsYes ? "YES" : "NO"}…`,
        subtitle: isOneClick ? "Signing via 1-Click key" : "Confirm in your browser wallet",
      });

      try {
        const res = (await onSendMessage({
          type: "JUPITER_PLACE_5M_BET",
          marketId: activeEventMarket.marketId,
          symbol: selectedEvent.category.toUpperCase(),
          isUp: eventIsYes,
          isYes: eventIsYes,
          depositUsd: parsedAmount,
          jupiterUrl: selectedEvent.jupiterUrl,
          outcomeLabel: outcomeName.slice(0, 48),
        })) as BackgroundResponse | undefined;

        if (res?.ok && res.jupiterBet) {
          const jb = res.jupiterBet;
          if (jb.status === "submitted") {
            setReceipt({
              status: "success",
              title: `${eventIsYes ? "YES" : "NO"} order placed`,
              subtitle: `${outcomeName} · $${parsedAmount.toFixed(0)} → Est. ${formatPrice(jb.quote.payoutUsd)}`,
              signature: jb.signature,
              routeLabel:
                jb.route === "option2_local" ? "⚡ Placed with 1-Click" : "Signed via Wallet",
            });
            void loadPositions();
            void loadProfile();
            void loadPredictBalances(true);
          } else {
            setReceipt({ status: "failed", title: "Prediction not placed", subtitle: jb.message });
            void loadPredictBalances(true);
          }
        } else {
          setReceipt({
            status: "failed",
            title: "Prediction not placed",
            subtitle: res && !res.ok ? res.error : "Could not reach Jupiter API.",
          });
          void loadPredictBalances(true);
        }
      } catch (err) {
        setReceipt({
          status: "failed",
          title: "Prediction not placed",
          subtitle: err instanceof Error ? err.message : "Unexpected error.",
        });
      } finally {
        setSubmitting(false);
      }
      return;
    }

    if (!activeRound) {
      setSubmitting(false);
      return;
    }

    setReceipt({
      status: "pending",
      title: `Predicting ${isUp ? "UP" : "DOWN"} · ${activeRound.symbol}…`,
      subtitle: isOneClick ? "Signing via 1-Click key" : "Confirm in your browser wallet",
    });

    try {
      const res = (await onSendMessage({
        type: "JUPITER_PLACE_5M_BET",
        marketId: activeMarketId,
        symbol: activeRound.symbol,
        isUp,
        isYes: true,
        depositUsd: parsedAmount,
        jupiterUrl: activeRound.jupiterUrl,
      })) as BackgroundResponse | undefined;

      if (res?.ok && res.jupiterBet) {
        const jb = res.jupiterBet;
        if (jb.status === "submitted") {
          setReceipt({
            status: "success",
            title: `${isUp ? "UP" : "DOWN"} on ${activeRound.symbol} 5m placed`,
            subtitle: `$${parsedAmount.toFixed(0)} stake · Est. payout ${formatPrice(jb.quote.payoutUsd)}`,
            signature: jb.signature,
            routeLabel:
              jb.route === "option2_local" ? "⚡ Placed with 1-Click" : "Signed via Wallet",
          });
          void loadPositions();
          void loadPredictBalances(true);
        } else {
          setReceipt({ status: "failed", title: "Prediction not placed", subtitle: jb.message });
          void loadPredictBalances(true);
        }
      } else {
        setReceipt({
          status: "failed",
          title: "Prediction not placed",
          subtitle: res && !res.ok ? res.error : "Could not reach Jupiter API.",
        });
        void loadPredictBalances(true);
      }
    } catch (err) {
      setReceipt({
        status: "failed",
        title: "Prediction not placed",
        subtitle: err instanceof Error ? err.message : "Unexpected error.",
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleRefresh = useCallback(() => {
    void loadPredictBalances(true);
    void loadPositions();
    void loadProfile();
    void loadTradingStatus();
    if (searchOpen && searchQuery.trim().length >= 2) {
      void loadEvents({ cat: "trending", query: searchQuery.trim(), force: true });
      return;
    }
    if (category === "5m") {
      onRefreshRounds();
      return;
    }
    void loadEvents({ cat: category, force: true });
  }, [
    loadPredictBalances,
    loadPositions,
    loadProfile,
    loadTradingStatus,
    searchOpen,
    searchQuery,
    category,
    onRefreshRounds,
    loadEvents,
  ]);

  // Silently refresh predictions & balances when returning focus (replaces manual Refresh button)
  const lastFocusRefreshRef = useRef(0);
  useEffect(() => {
    const refreshOnReturn = () => {
      const now = Date.now();
      if (now - lastFocusRefreshRef.current < 15_000) return;
      lastFocusRefreshRef.current = now;
      handleRefresh();
    };
    const onVis = () => {
      if (document.visibilityState === "visible") refreshOnReturn();
    };
    window.addEventListener("focus", refreshOnReturn);
    document.addEventListener("visibilitychange", onVis);
    return () => {
      window.removeEventListener("focus", refreshOnReturn);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [handleRefresh]);

  const immediate = useMotionImmediate();
  const predictViewKey = selectedEvent
    ? `ev:${selectedEvent.eventId}`
    : searchOpen
      ? "search"
      : `cat:${category}`;
  const prevPredictViewRef = useRef<{ key: string; wasEvent: boolean } | null>(null);
  const [predictViewSpring] = useSpring(() => {
    const prev = prevPredictViewRef.current;
    const isEventNow = Boolean(selectedEvent);
    prevPredictViewRef.current = { key: predictViewKey, wasEvent: isEventNow };
    if (!prev) {
      return {
        from: { opacity: 1, x: 0, y: 0 },
        to: { opacity: 1, x: 0, y: 0 },
        immediate: true,
      };
    }
    const fromState =
      isEventNow && !prev.wasEvent
        ? { opacity: 0.45, x: 16, y: 0 }
        : !isEventNow && prev.wasEvent
          ? { opacity: 0.55, x: -14, y: 0 }
          : { opacity: 0.72, x: 0, y: 5 };
    return {
      from: fromState,
      to: { opacity: 1, x: 0, y: 0 },
      reset: true,
      config: isEventNow !== prev.wasEvent ? SPRING_SHEET : SPRING_SNAPPY,
      immediate,
    };
  }, [predictViewKey]);

  const [searchBarSpring] = useSpring(
    () => ({
      from: { opacity: searchOpen ? 0 : 1, x: searchOpen ? 10 : 0 },
      to: { opacity: 1, x: 0 },
      reset: searchOpen,
      config: SPRING_SNAPPY,
      immediate,
    }),
    [searchOpen],
  );

  const claimableCount = useMemo(() => positions.filter((p) => p.claimable).length, [positions]);
  const visiblePositions = useMemo(
    () => positions.slice(0, Math.max(4, claimableCount)),
    [positions, claimableCount],
  );
  const positionTransitions = useTransition(visiblePositions, {
    keys: (p) => p.id,
    initial: { opacity: 1, y: 0 },
    from: { opacity: 0, y: 6 },
    enter: { opacity: 1, y: 0 },
    leave: { opacity: 0, y: -4 },
    config: SPRING_SHEET,
    immediate,
  });

  if (receipt) {
    const failed = receipt.status === "failed";
    const pending = receipt.status === "pending";
    const statusIcon = pending ? (
      <div
        style={{
          width: 42,
          height: 42,
          borderRadius: 999,
          border: "2.5px solid rgba(255,255,255,0.14)",
          borderTopColor: "#64D9E7",
          animation: "calovan-spin 0.9s linear infinite",
        }}
      />
    ) : failed ? (
      <XCircle size={40} color="#FF766B" strokeWidth={1.8} />
    ) : (
      <CheckCircle2 size={40} color="#C4F564" strokeWidth={1.8} />
    );

    return (
      <SpringReceiptCard status={receipt.status} icon={statusIcon}>
        <div style={{ fontSize: 16, fontWeight: 700 }}>{receipt.title}</div>
        {receipt.subtitle && (
          <div style={{ fontSize: 12, color: "#A5AEBB", lineHeight: 1.45, maxWidth: 310 }}>
            {receipt.subtitle}
          </div>
        )}
        {receipt.routeLabel && (
          <div style={{ fontSize: 11, color: "#64D9E7", fontWeight: 600 }}>
            {receipt.routeLabel}
          </div>
        )}
        {receipt.signature && (
          <a
            href={`https://solscan.io/tx/${encodeURIComponent(receipt.signature)}`}
            target="_blank"
            rel="noopener noreferrer"
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 4,
              fontSize: 11,
              color: "#C4F564",
              textDecoration: "none",
              fontWeight: 600,
            }}
          >
            Solscan ({receipt.signature.slice(0, 8)}…)
            <ExternalLink size={11} />
          </a>
        )}
        <button
          type="button"
          disabled={pending}
          onClick={() => setReceipt(null)}
          className={failed ? "cal-pill-btn cal-btn-primary" : "cal-pill-btn cal-btn-outline"}
          style={{ width: "100%", height: 36, fontSize: 12, marginTop: 4 }}
        >
          {failed ? "Try again" : "Done"}
        </button>
      </SpringReceiptCard>
    );
  }

  // Stake row renderer shared cleanly between 5m ticket and Event ticket
  const renderStakeRow = (estPayout: number, loadingPayout = false) => (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 8,
        paddingTop: 10,
        borderTop: "1px solid rgba(255,255,255,0.08)",
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 5, flexShrink: 0 }}>
        <div
          onClick={() => amountInputRef.current?.focus()}
          className="cal-lg-token"
          style={{
            height: 28,
            padding: "0 9px",
            gap: 2,
            borderRadius: 999,
            borderColor: amountFocused ? "rgba(100,217,231,0.62)" : undefined,
            cursor: "text",
          }}
        >
          <span style={{ fontSize: 12, color: "#8B93A1", fontWeight: 600 }}>$</span>
          <span
            className="cal-tabular"
            style={{
              display: "inline-grid",
              alignItems: "center",
              fontSize: 13,
              fontWeight: 700,
            }}
          >
            <span
              aria-hidden="true"
              style={{
                gridArea: "1 / 1",
                visibility: "hidden",
                whiteSpace: "pre",
                paddingRight: 2,
              }}
            >
              {amountText || "0"}
            </span>
            <input
              ref={amountInputRef}
              type="text"
              size={1}
              inputMode="decimal"
              aria-label="Prediction stake in USD"
              value={amountText}
              onChange={(e) => handleStakeChange(e.target.value)}
              onFocus={(e) => {
                setAmountFocused(true);
                e.currentTarget.select();
              }}
              onBlur={() => setAmountFocused(false)}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === "Escape") e.currentTarget.blur();
              }}
              className="cal-tabular"
              style={{
                gridArea: "1 / 1",
                width: "100%",
                minWidth: 16,
                maxWidth: 64,
                background: "transparent",
                border: "none",
                outline: "none",
                color: "#FFFFFF",
                fontSize: 13,
                fontWeight: 700,
                padding: 0,
                caretColor: "#64D9E7",
              }}
            />
          </span>
        </div>

        {[5, 10, 25].map((preset) => {
          const active = Math.round(parsedAmount) === preset;
          return (
            <button
              key={preset}
              type="button"
              className={`cal-lg-chip cal-tabular ${active ? "cal-lg-chip--cyan" : ""}`}
              style={{ height: 26, padding: "0 8px", fontSize: 11 }}
              onMouseDown={(e) => {
                e.preventDefault();
                updateStake(preset);
              }}
            >
              ${preset}
            </button>
          );
        })}
      </div>

      <div
        className="cal-tabular"
        style={{
          fontSize: 11,
          color: "#8B93A1",
          textAlign: "right",
          overflow: "hidden",
          textOverflow: "ellipsis",
          whiteSpace: "nowrap",
        }}
      >
        {loadingPayout ? (
          <span
            className="cal-shimmer cal-shimmer--soft"
            aria-hidden="true"
            style={{ width: 68, height: 12, borderRadius: 4, verticalAlign: "middle" }}
          />
        ) : estPayout > 0 ? (
          <>
            Win{" "}
            <strong style={{ color: "#C4F564" }}>
              <AnimatedNumber value={estPayout} format={formatPrice} />
            </strong>
          </>
        ) : (
          "Min $5 USDC"
        )}
      </div>
    </div>
  );

  // 5m calculations
  const upOdds = activeRound?.upPriceUsd ?? 0.5;
  const downOdds = activeRound?.downPriceUsd ?? 0.5;
  const totalOdds = upOdds + downOdds > 0 ? upOdds + downOdds : 1;
  const upPct = Math.max(12, Math.min(88, Math.round((upOdds / totalOdds) * 100)));
  const urgent = activeRound !== null && remainingSec <= 45;
  const est5mPayout =
    quote && quote.payoutUsd > 0
      ? quote.payoutUsd
      : validAmount && activeRound
        ? parsedAmount * ((isUp ? activeRound.upMultiplier : activeRound.downMultiplier) ?? 0)
        : 0;

  // Focused event calculations
  const evYesOdds = activeEventMarket?.yesPriceUsd ?? 0.5;
  const evNoOdds = activeEventMarket?.noPriceUsd ?? 0.5;
  const evTotalOdds = evYesOdds + evNoOdds > 0 ? evYesOdds + evNoOdds : 1;
  const evYesPct = Math.max(8, Math.min(92, Math.round((evYesOdds / evTotalOdds) * 100)));
  const estEventPayout =
    quote && quote.payoutUsd > 0
      ? quote.payoutUsd
      : validAmount && activeEventMarket
        ? parsedAmount *
          ((eventIsYes ? activeEventMarket.yesMultiplier : activeEventMarket.noMultiplier) ?? 0)
        : 0;

  const activeCategoryLabel = PREDICT_CATEGORIES.find((c) => c.id === category)?.label ?? "Events";

  const footerLink =
    selectedEvent?.jupiterUrl ?? activeRound?.jupiterUrl ?? "https://jup.ag/prediction";

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      {/* 1. Single-Row Category Strip (or Inline Search Pill) */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 6,
        }}
      >
        {searchOpen ? (
          <animated.div
            className="cal-lg-token"
            style={{
              flex: 1,
              height: 28,
              padding: "0 9px",
              borderRadius: 999,
              gap: 6,
              borderColor: "rgba(100,217,231,0.45)",
              minWidth: 0,
              opacity: searchBarSpring.opacity,
              transform: searchBarSpring.x.to((x) => `translate3d(${x}px, 0, 0)`),
            }}
          >
            <Search size={12} color="#64D9E7" style={{ flexShrink: 0 }} />
            <input
              ref={searchInputRef}
              type="text"
              value={searchQuery}
              onChange={(e) => {
                setSelectedEvent(null);
                setSearchQuery(e.target.value);
              }}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  setSearchOpen(false);
                  setSearchQuery("");
                }
              }}
              placeholder="Search news, world, sports…"
              aria-label="Search Jupiter prediction markets"
              style={{
                flex: 1,
                minWidth: 0,
                background: "transparent",
                border: "none",
                outline: "none",
                color: "#FFFFFF",
                fontSize: 11.5,
                fontWeight: 500,
              }}
            />
            <button
              type="button"
              className="cal-btn-ghost"
              title="Close search"
              style={{ padding: 0, display: "inline-flex", color: "#8B93A1" }}
              onClick={() => {
                setSearchOpen(false);
                setSearchQuery("");
                setSelectedEvent(null);
              }}
            >
              <X size={12} />
            </button>
          </animated.div>
        ) : (
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 4,
              overflowX: "auto",
              scrollbarWidth: "none",
              minWidth: 0,
              flex: 1,
              paddingRight: 16,
              WebkitMaskImage:
                "linear-gradient(to right, #000 0%, #000 calc(100% - 22px), transparent 100%)",
              maskImage:
                "linear-gradient(to right, #000 0%, #000 calc(100% - 22px), transparent 100%)",
            }}
          >
            {PREDICT_CATEGORIES.map((cat) => {
              const active = category === cat.id;
              return (
                <button
                  key={cat.id}
                  type="button"
                  className={`cal-lg-chip cal-predict-cat ${active ? "cal-lg-chip--cyan is-active" : ""}`}
                  style={{
                    height: 28,
                    padding: cat.id === "5m" ? "0 10px 0 8px" : "0 11px",
                    fontSize: 11.5,
                    flexShrink: 0,
                    gap: 4,
                  }}
                  onClick={() => {
                    setSelectedEvent(null);
                    setQuote(null);
                    if (cat.id !== "5m") {
                      const cached = eventsCacheRef.current.get(`c:${cat.id}`);
                      if (cached) {
                        setEvents(cached);
                        setLoadingEvents(false);
                      } else {
                        setEvents([]);
                        setLoadingEvents(true);
                      }
                      setEventsError(null);
                    }
                    setCategory(cat.id);
                  }}
                >
                  {cat.id === "5m" && <Zap size={10} />}
                  <span>{cat.label}</span>
                </button>
              );
            })}
          </div>
        )}

        {!searchOpen && (
          <div style={{ display: "flex", alignItems: "center", gap: 4, flexShrink: 0 }}>
            <button
              type="button"
              className="cal-lg-icon-btn"
              title="Search prediction markets"
              style={{ width: 28, height: 28 }}
              onClick={() => {
                setSelectedEvent(null);
                setSearchOpen(true);
                window.setTimeout(() => searchInputRef.current?.focus(), 30);
              }}
            >
              <Search size={11} />
            </button>
          </div>
        )}
      </div>

      {/* 2. Main Predict View Body (directional spring on category switch & event drill-in/back) */}
      <animated.div
        style={{
          opacity: predictViewSpring.opacity,
          transform: to(
            [predictViewSpring.x, predictViewSpring.y],
            (x, y) => `translate3d(${x}px, ${y}px, 0)`,
          ),
        }}
      >
        {/* 2A. 5-MINUTE CRYPTO ROUNDS VIEW */}
        {!isEventBrowseMode &&
          !selectedEvent &&
          (() => {
            const is5mLoading = loadingRounds && !activeRound;
            const left5mColumn = (
              <div style={{ display: "flex", flexDirection: "column", gap: 10, minWidth: 0 }}>
                {/* Compact Asset Chips + Live Countdown (in wide view, chips move to the right Live 5m Board) */}
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                  }}
                >
                  {wide ? (
                    <span
                      style={{
                        fontSize: 10.5,
                        fontWeight: 700,
                        letterSpacing: "0.06em",
                        color: "#7C8594",
                        textTransform: "uppercase",
                      }}
                    >
                      Active 5m Round
                    </span>
                  ) : (
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 5,
                        overflowX: "auto",
                        scrollbarWidth: "none",
                        minWidth: 0,
                        flex: 1,
                        paddingRight: rounds.length > 3 ? 14 : 0,
                        WebkitMaskImage:
                          rounds.length > 3
                            ? "linear-gradient(to right, #000 0%, #000 calc(100% - 22px), transparent 100%)"
                            : undefined,
                        maskImage:
                          rounds.length > 3
                            ? "linear-gradient(to right, #000 0%, #000 calc(100% - 22px), transparent 100%)"
                            : undefined,
                      }}
                    >
                      {rounds.length > 0 ? (
                        rounds.slice(0, 6).map((r) => {
                          const selected = activeRound?.eventId === r.eventId;
                          return (
                            <button
                              key={r.eventId}
                              type="button"
                              className={`cal-lg-chip ${selected ? "cal-lg-chip--cyan" : ""}`}
                              style={{
                                height: 26,
                                padding: "0 8px 0 6px",
                                fontSize: 11,
                                flexShrink: 0,
                              }}
                              onClick={() => onSelectSymbol(r.symbol)}
                            >
                              <AssetIcon symbol={r.symbol} size={14} />
                              <span>{r.symbol}</span>
                            </button>
                          );
                        })
                      ) : is5mLoading ? (
                        [26, 28, 26, 34].map((labelW, idx) => (
                          <span
                            key={idx}
                            className="cal-lg-chip"
                            aria-hidden="true"
                            style={{
                              height: 26,
                              padding: "0 8px 0 6px",
                              flexShrink: 0,
                              pointerEvents: "none",
                              gap: 5,
                            }}
                          >
                            <span
                              className="cal-shimmer"
                              style={{ width: 14, height: 14, borderRadius: 999 }}
                            />
                            <span
                              className="cal-shimmer cal-shimmer--soft"
                              style={{ width: labelW, height: 10, borderRadius: 4 }}
                            />
                          </span>
                        ))
                      ) : (
                        <span style={{ fontSize: 11, color: "#8B93A1" }}>
                          {roundsError || "No live 5m rounds"}
                        </span>
                      )}
                    </div>
                  )}

                  {is5mLoading ? (
                    <span
                      className="cal-shimmer cal-shimmer--cyan"
                      aria-hidden="true"
                      style={{
                        width: 66,
                        height: 26,
                        borderRadius: 999,
                        border: "1px solid rgba(100,217,231,0.22)",
                        flexShrink: 0,
                      }}
                    />
                  ) : (
                    <span
                      className={`cal-lg-chip cal-tabular ${urgent ? "" : "cal-lg-chip--cyan"}`}
                      style={{
                        height: 26,
                        padding: "0 9px",
                        fontSize: 11,
                        fontWeight: 700,
                        flexShrink: 0,
                        ...(urgent
                          ? {
                              color: "#FF766B",
                              borderColor: "rgba(255,118,107,0.45)",
                              background: "rgba(255,118,107,0.12)",
                            }
                          : {}),
                      }}
                    >
                      <Clock size={11} />
                      {activeRound ? formatCountdown(remainingSec) : "05:00"}
                    </span>
                  )}
                </div>

                {/* Main 5m UP / DOWN Liquid Glass Card */}
                <div
                  className="cal-lg-card"
                  aria-busy={is5mLoading || undefined}
                  style={{
                    padding: "13px 13px 12px",
                    display: "flex",
                    flexDirection: "column",
                    gap: 11,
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
                    {is5mLoading ? (
                      <>
                        <div style={{ display: "flex", alignItems: "center", gap: 7, minWidth: 0 }}>
                          <span
                            className="cal-shimmer"
                            aria-hidden="true"
                            style={{ width: 18, height: 18, borderRadius: 999, flexShrink: 0 }}
                          />
                          <span
                            className="cal-shimmer"
                            aria-hidden="true"
                            style={{ width: 142, height: 14, borderRadius: 5 }}
                          />
                        </div>
                        <span
                          className="cal-shimmer cal-shimmer--soft"
                          aria-hidden="true"
                          style={{ width: 52, height: 10, borderRadius: 4, flexShrink: 0 }}
                        />
                      </>
                    ) : (
                      <>
                        <div style={{ display: "flex", alignItems: "center", gap: 7, minWidth: 0 }}>
                          <AssetIcon symbol={activeRound?.symbol || symbol} size={18} />
                          <span
                            style={{
                              fontSize: 13.5,
                              fontWeight: 700,
                              color: "#F5F7FA",
                              whiteSpace: "nowrap",
                              overflow: "hidden",
                              textOverflow: "ellipsis",
                            }}
                          >
                            {activeRound
                              ? `${activeRound.symbol} 5m Up or Down`
                              : `${symbol} 5m Round`}
                          </span>
                        </div>
                        {activeRound && activeRound.volumeUsd > 0 && (
                          <span
                            className="cal-tabular"
                            style={{ fontSize: 10.5, color: "#7C8594", flexShrink: 0 }}
                          >
                            Vol {formatCompactUsd(activeRound.volumeUsd)}
                          </span>
                        )}
                      </>
                    )}
                  </div>

                  {is5mLoading ? (
                    <div
                      style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}
                      aria-hidden="true"
                    >
                      {[
                        { tint: "cal-shimmer--lime", labelW: 36 },
                        { tint: "cal-shimmer--coral", labelW: 50 },
                      ].map((side, idx) => (
                        <div
                          key={idx}
                          className="cal-predict-side"
                          style={{
                            padding: "11px 11px 10px",
                            borderRadius: 14,
                            border: "1px solid rgba(255,255,255,0.08)",
                            background: "rgba(255,255,255,0.03)",
                            display: "flex",
                            flexDirection: "column",
                            alignItems: "flex-start",
                            gap: 6,
                          }}
                        >
                          <div
                            style={{
                              width: "100%",
                              display: "flex",
                              alignItems: "center",
                              justifyContent: "space-between",
                            }}
                          >
                            <span
                              className={`cal-shimmer ${side.tint}`}
                              style={{ width: side.labelW, height: 13, borderRadius: 5 }}
                            />
                            <span
                              className="cal-shimmer cal-shimmer--soft"
                              style={{ width: 32, height: 11, borderRadius: 4 }}
                            />
                          </div>
                          <span
                            className="cal-shimmer"
                            style={{ width: 46, height: 22, borderRadius: 6 }}
                          />
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
                      <button
                        type="button"
                        className={`cal-predict-side ${isUp ? "cal-predict-side--up" : ""}`}
                        onClick={() => setIsUp(true)}
                        style={{
                          padding: "11px 11px 10px",
                          borderRadius: 14,
                          border: isUp
                            ? "1px solid rgba(196,245,100,0.62)"
                            : "1px solid rgba(255,255,255,0.09)",
                          background: isUp
                            ? "radial-gradient(120% 100% at 15% 0%, rgba(196,245,100,0.22), rgba(18,24,18,0.55) 75%)"
                            : "rgba(255,255,255,0.03)",
                          boxShadow: isUp
                            ? "inset 0 1px 0 rgba(255,255,255,0.26), 0 8px 20px rgba(196,245,100,0.12)"
                            : "inset 0 1px 0 rgba(255,255,255,0.08)",
                          display: "flex",
                          flexDirection: "column",
                          alignItems: "flex-start",
                          gap: 4,
                          textAlign: "left",
                          transition:
                            "border-color 140ms ease, background 140ms ease, transform 120ms ease",
                        }}
                      >
                        <div
                          style={{
                            width: "100%",
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "space-between",
                          }}
                        >
                          <span
                            style={{
                              display: "inline-flex",
                              alignItems: "center",
                              gap: 3,
                              fontSize: 12,
                              fontWeight: 700,
                              color: isUp ? "#C4F564" : "#B7C0CE",
                            }}
                          >
                            <ArrowUpRight size={13} />
                            UP
                          </span>
                          <span
                            className="cal-tabular"
                            style={{ fontSize: 11, color: "#8B93A1", fontWeight: 600 }}
                          >
                            {activeRound?.upMultiplier
                              ? `${activeRound.upMultiplier.toFixed(2)}×`
                              : "—"}
                          </span>
                        </div>
                        <div
                          className="cal-tabular"
                          style={{
                            fontSize: 19,
                            fontWeight: 700,
                            letterSpacing: "-0.02em",
                            color: isUp ? "#C4F564" : "#F5F7FA",
                          }}
                        >
                          {activeRound ? formatCents(upOdds) : "—"}
                        </div>
                      </button>

                      <button
                        type="button"
                        className={`cal-predict-side ${!isUp ? "cal-predict-side--down" : ""}`}
                        onClick={() => setIsUp(false)}
                        style={{
                          padding: "11px 11px 10px",
                          borderRadius: 14,
                          border: !isUp
                            ? "1px solid rgba(255,118,107,0.62)"
                            : "1px solid rgba(255,255,255,0.09)",
                          background: !isUp
                            ? "radial-gradient(120% 100% at 85% 0%, rgba(255,118,107,0.22), rgba(26,16,18,0.58) 75%)"
                            : "rgba(255,255,255,0.03)",
                          boxShadow: !isUp
                            ? "inset 0 1px 0 rgba(255,255,255,0.22), 0 8px 20px rgba(255,118,107,0.14)"
                            : "inset 0 1px 0 rgba(255,255,255,0.08)",
                          display: "flex",
                          flexDirection: "column",
                          alignItems: "flex-start",
                          gap: 4,
                          textAlign: "left",
                          transition:
                            "border-color 140ms ease, background 140ms ease, transform 120ms ease",
                        }}
                      >
                        <div
                          style={{
                            width: "100%",
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "space-between",
                          }}
                        >
                          <span
                            style={{
                              display: "inline-flex",
                              alignItems: "center",
                              gap: 3,
                              fontSize: 12,
                              fontWeight: 700,
                              color: !isUp ? "#FF766B" : "#B7C0CE",
                            }}
                          >
                            <ArrowDownRight size={13} />
                            DOWN
                          </span>
                          <span
                            className="cal-tabular"
                            style={{ fontSize: 11, color: "#8B93A1", fontWeight: 600 }}
                          >
                            {activeRound?.downMultiplier
                              ? `${activeRound.downMultiplier.toFixed(2)}×`
                              : "—"}
                          </span>
                        </div>
                        <div
                          className="cal-tabular"
                          style={{
                            fontSize: 19,
                            fontWeight: 700,
                            letterSpacing: "-0.02em",
                            color: !isUp ? "#FF766B" : "#F5F7FA",
                          }}
                        >
                          {activeRound ? formatCents(downOdds) : "—"}
                        </div>
                      </button>
                    </div>
                  )}

                  {/* Dual-Tone Probability Split Bar */}
                  {is5mLoading ? (
                    <div
                      className="cal-shimmer"
                      aria-hidden="true"
                      style={{ width: "100%", height: 5, borderRadius: 999 }}
                    />
                  ) : (
                    <SpringOddsBar pct={upPct} />
                  )}

                  {renderStakeRow(est5mPayout, is5mLoading)}
                </div>

                {((!is5mLoading && (validationError || gasBlocker)) ||
                  (insufficientFunds && attemptedInsufficient)) && (
                  <div
                    style={{
                      fontSize: 11,
                      color: insufficientFunds && attemptedInsufficient ? "#FF766B" : "#F5B942",
                      textAlign: "center",
                      marginTop: -4,
                      marginBottom: -4,
                    }}
                  >
                    {(!is5mLoading && (validationError || gasBlocker)) ||
                      `Insufficient funds ($${Math.max(0, knownPredictBalance ?? 0).toFixed(2)} USDC available).`}
                  </div>
                )}

                <SlideToConfirm
                  label={
                    hasWallet
                      ? `Slide to Predict ${isUp ? "UP" : "DOWN"} · $${
                          Number.isFinite(parsedAmount) && parsedAmount > 0
                            ? Math.round(parsedAmount)
                            : "—"
                        }`
                      : "Connect wallet to predict"
                  }
                  tint={isUp ? "#C4F564" : "#FF766B"}
                  onTint={isUp ? "#070A06" : "#FFFFFF"}
                  enabled={
                    hasWallet &&
                    !validationError &&
                    !gasBlocker &&
                    !insufficientFunds &&
                    !submitting
                  }
                  working={submitting}
                  onConfirm={() => void executePrediction()}
                  onDisabledAttempt={() => {
                    if (insufficientFunds) setAttemptedInsufficient(true);
                  }}
                />
              </div>
            );

            if (!wide) return left5mColumn;

            return (
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "minmax(0, 1.22fr) minmax(192px, 0.78fr)",
                  gap: 11,
                  alignItems: "start",
                }}
              >
                {left5mColumn}

                {/* Right Rail (Wide): Live 5m Markets Board */}
                <div
                  className="cal-lg-card"
                  style={{
                    padding: "11px 11px 10px",
                    display: "flex",
                    flexDirection: "column",
                    gap: 7,
                    minWidth: 0,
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
                        fontSize: 10,
                        fontWeight: 700,
                        letterSpacing: "0.07em",
                        color: "#8B93A1",
                      }}
                    >
                      LIVE 5M MARKETS
                    </span>
                    {rounds.length > 0 && (
                      <span className="cal-tabular" style={{ fontSize: 10, color: "#6E7582" }}>
                        {rounds.length} live
                      </span>
                    )}
                  </div>

                  {is5mLoading ? (
                    <div
                      style={{ display: "flex", flexDirection: "column", gap: 6 }}
                      aria-hidden="true"
                    >
                      {[0, 1, 2, 3].map((idx) => (
                        <div
                          key={idx}
                          style={{
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "space-between",
                            padding: "7px 8px",
                            borderRadius: 10,
                            background: "rgba(255,255,255,0.03)",
                            border: "1px solid rgba(255,255,255,0.06)",
                          }}
                        >
                          <div style={{ display: "flex", alignItems: "center", gap: 7 }}>
                            <span
                              className="cal-shimmer"
                              style={{ width: 16, height: 16, borderRadius: 999 }}
                            />
                            <span
                              className="cal-shimmer"
                              style={{ width: 32, height: 11, borderRadius: 4 }}
                            />
                          </div>
                          <div style={{ display: "flex", gap: 4 }}>
                            <span
                              className="cal-shimmer cal-shimmer--lime"
                              style={{ width: 34, height: 18, borderRadius: 6 }}
                            />
                            <span
                              className="cal-shimmer cal-shimmer--coral"
                              style={{ width: 34, height: 18, borderRadius: 6 }}
                            />
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : rounds.length === 0 ? (
                    <div style={{ fontSize: 11, color: "#7C8594", padding: "8px 2px" }}>
                      {roundsError || "No active 5m rounds right now."}
                    </div>
                  ) : (
                    <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
                      {rounds.slice(0, 8).map((r) => {
                        const selected = activeRound?.eventId === r.eventId;
                        return (
                          <button
                            key={r.eventId}
                            type="button"
                            onClick={() => onSelectSymbol(r.symbol)}
                            style={{
                              display: "flex",
                              alignItems: "center",
                              justifyContent: "space-between",
                              gap: 8,
                              width: "100%",
                              padding: "7px 8px",
                              borderRadius: 10,
                              border: selected
                                ? "1px solid rgba(100,217,231,0.42)"
                                : "1px solid rgba(255,255,255,0.06)",
                              background: selected
                                ? "rgba(100,217,231,0.09)"
                                : "rgba(255,255,255,0.03)",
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
                              }}
                            >
                              <AssetIcon symbol={r.symbol} size={16} />
                              <span
                                style={{
                                  fontSize: 12,
                                  fontWeight: 700,
                                  color: selected ? "#FFFFFF" : "#D6DCE6",
                                }}
                              >
                                {r.symbol}
                              </span>
                            </span>
                            <span
                              className="cal-tabular"
                              style={{
                                display: "inline-flex",
                                alignItems: "center",
                                gap: 4,
                                flexShrink: 0,
                              }}
                            >
                              <span
                                style={{
                                  padding: "2px 6px",
                                  borderRadius: 6,
                                  background: "rgba(196,245,100,0.11)",
                                  color: "#C4F564",
                                  fontSize: 10,
                                  fontWeight: 700,
                                }}
                              >
                                {formatCents(r.upPriceUsd)}
                              </span>
                              <span
                                style={{
                                  padding: "2px 6px",
                                  borderRadius: 6,
                                  background: "rgba(255,118,107,0.1)",
                                  color: "#FF766B",
                                  fontSize: 10,
                                  fontWeight: 700,
                                }}
                              >
                                {formatCents(r.downPriceUsd)}
                              </span>
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>
            );
          })()}

        {/* 2B. REAL-WORLD EVENTS BROWSE FEED (News / World / Sports / Macro / Culture / Tech / Search) */}
        {isEventBrowseMode &&
          !selectedEvent &&
          (() => {
            const showEventSkeletons = loadingEvents && events.length === 0;
            const hasOverflowFade = !wide && (showEventSkeletons || events.length > 2);
            const eventSkeletons = wide
              ? [
                  { titleW: "78%", metaW: [46, 30, 56], rows: ["36%", "28%"] },
                  { titleW: "84%", metaW: [40, 30, 52], rows: ["30%", "24%"] },
                  { titleW: "68%", metaW: [48, 34, 58], rows: ["44%", "34%"] },
                  { titleW: "74%", metaW: [42, 30, 50], rows: ["34%", "26%"] },
                ]
              : [
                  { titleW: "78%", metaW: [46, 30, 56], rows: ["36%", "28%"] },
                  { titleW: "84%", metaW: [40, 30, 52], rows: ["30%", "24%"] },
                  { titleW: "68%", metaW: [48, 34, 58], rows: ["44%", "34%"] },
                ];
            return (
              <div
                className="cal-scroll cal-predict-events-grid"
                aria-busy={showEventSkeletons || undefined}
                aria-label={showEventSkeletons ? "Loading prediction markets" : undefined}
                style={{
                  maxHeight:
                    surface === "sidepanel"
                      ? "calc(100vh - 148px)"
                      : wide
                        ? "calc(100vh - 142px)"
                        : 344,
                  overflowY: "auto",
                  paddingRight: 2,
                  paddingBottom: hasOverflowFade ? 14 : 4,
                  WebkitMaskImage: hasOverflowFade
                    ? "linear-gradient(to bottom, #000 0%, #000 calc(100% - 22px), transparent 100%)"
                    : undefined,
                  maskImage: hasOverflowFade
                    ? "linear-gradient(to bottom, #000 0%, #000 calc(100% - 22px), transparent 100%)"
                    : undefined,
                }}
              >
                {showEventSkeletons ? (
                  eventSkeletons.map((skel, idx) => (
                    <div
                      key={idx}
                      className="cal-lg-card"
                      aria-hidden="true"
                      style={{
                        padding: "10px 11px",
                        borderRadius: 15,
                        display: "flex",
                        flexDirection: "column",
                        gap: 8,
                      }}
                    >
                      {/* Exact Event Header Shape: 28×28 rx-8 icon + title + compact metadata */}
                      <div
                        style={{ display: "flex", alignItems: "flex-start", gap: 9, width: "100%" }}
                      >
                        <span
                          className="cal-shimmer"
                          style={{
                            width: 28,
                            height: 28,
                            borderRadius: 8,
                            flexShrink: 0,
                          }}
                        />
                        <div
                          style={{
                            flex: 1,
                            minWidth: 0,
                            display: "flex",
                            flexDirection: "column",
                            gap: 5,
                            paddingTop: 1,
                          }}
                        >
                          <span
                            className="cal-shimmer"
                            style={{ width: skel.titleW, height: 13, borderRadius: 5 }}
                          />
                          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                            {skel.metaW.map((w, mIdx) => (
                              <span
                                key={mIdx}
                                className="cal-shimmer cal-shimmer--soft"
                                style={{ width: w, height: 9, borderRadius: 4 }}
                              />
                            ))}
                          </div>
                        </div>
                      </div>

                      {/* Exact Outcome Rows Shape: 2 pill rows with left label + right [¢] [No] buttons */}
                      <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                        {skel.rows.map((rowW, rIdx) => (
                          <div
                            key={rIdx}
                            style={{
                              display: "flex",
                              alignItems: "center",
                              justifyContent: "space-between",
                              gap: 8,
                              padding: "4px 6px 4px 8px",
                              borderRadius: 10,
                              background: "rgba(255,255,255,0.035)",
                              border: "1px solid rgba(255,255,255,0.06)",
                            }}
                          >
                            <span
                              className="cal-shimmer"
                              style={{ width: rowW, height: 12, borderRadius: 5 }}
                            />
                            <div
                              style={{
                                display: "flex",
                                alignItems: "center",
                                gap: 4,
                                flexShrink: 0,
                              }}
                            >
                              <span
                                className="cal-shimmer cal-shimmer--lime"
                                style={{
                                  width: 40,
                                  height: 22,
                                  borderRadius: 7,
                                  border: "1px solid rgba(196,245,100,0.18)",
                                }}
                              />
                              <span
                                className="cal-shimmer cal-shimmer--coral"
                                style={{
                                  width: 32,
                                  height: 22,
                                  borderRadius: 7,
                                  border: "1px solid rgba(255,118,107,0.16)",
                                }}
                              />
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  ))
                ) : eventsError && events.length === 0 ? (
                  <div
                    className="cal-lg-card"
                    style={{
                      gridColumn: "1 / -1",
                      padding: "18px 14px",
                      textAlign: "center",
                      display: "flex",
                      flexDirection: "column",
                      alignItems: "center",
                      gap: 8,
                    }}
                  >
                    <div style={{ fontSize: 12, color: "#A5AEBB" }}>{eventsError}</div>
                    <button
                      type="button"
                      className="cal-lg-chip cal-lg-chip--cyan"
                      style={{ height: 28, padding: "0 12px", fontSize: 11 }}
                      onClick={handleRefresh}
                    >
                      Retry
                    </button>
                  </div>
                ) : events.length === 0 ? (
                  <div
                    className="cal-lg-card"
                    style={{
                      gridColumn: "1 / -1",
                      padding: "20px 14px",
                      textAlign: "center",
                      fontSize: 12,
                      color: "#8B93A1",
                    }}
                  >
                    {searchOpen
                      ? searchQuery.trim().length < 2
                        ? "Type at least 2 characters to search Jupiter markets."
                        : `No active markets found for “${searchQuery.trim()}”.`
                      : `No active ${activeCategoryLabel.toLowerCase()} markets right now.`}
                  </div>
                ) : (
                  <PredictEventCardList
                    events={events}
                    listKey={searchOpen ? `q:${searchQuery.trim().toLowerCase()}` : `c:${category}`}
                    onOpenEvent={openEventTicket}
                  />
                )}
              </div>
            );
          })()}

        {/* 2C. FOCUSED REAL-WORLD EVENT TRADE TICKET */}
        {selectedEvent &&
          activeEventMarket &&
          (() => {
            const hasMultiOutcomes = !selectedEvent.isBinary && selectedEvent.markets.length > 1;
            const otherEvents = events
              .filter((ev) => ev.eventId !== selectedEvent.eventId)
              .slice(0, 6);
            const ticketColumn = (
              <div style={{ display: "flex", flexDirection: "column", gap: 10, minWidth: 0 }}>
                {/* Compact Back Row */}
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                  }}
                >
                  <button
                    type="button"
                    className="cal-lg-chip"
                    style={{ height: 26, padding: "0 9px 0 7px", fontSize: 11, gap: 4 }}
                    onClick={() => {
                      setSelectedEvent(null);
                      setQuote(null);
                    }}
                  >
                    <ArrowLeft size={11} />
                    <span>{searchOpen ? "Search" : activeCategoryLabel}</span>
                  </button>

                  <span className="cal-tabular" style={{ fontSize: 10.5, color: "#7C8594" }}>
                    {selectedEvent.volumeUsd > 0
                      ? `${formatCompactUsd(selectedEvent.volumeUsd)} vol`
                      : ""}
                    {formatShortDate(selectedEvent.closeTimeSec)
                      ? ` · ${formatShortDate(selectedEvent.closeTimeSec)}`
                      : ""}
                  </span>
                </div>

                {/* Focused Event Liquid Glass Card */}
                <div
                  className="cal-lg-card"
                  style={{
                    padding: "13px 13px 12px",
                    display: "flex",
                    flexDirection: "column",
                    gap: 11,
                  }}
                >
                  <div style={{ display: "flex", alignItems: "flex-start", gap: 9 }}>
                    <EventThumb
                      imageUrl={selectedEvent.imageUrl}
                      category={selectedEvent.category}
                      size={28}
                      eager
                    />
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div
                        style={{
                          fontSize: 13,
                          fontWeight: 700,
                          color: "#F5F7FA",
                          lineHeight: 1.3,
                          display: "-webkit-box",
                          WebkitLineClamp: 2,
                          WebkitBoxOrient: "vertical",
                          overflow: "hidden",
                        }}
                      >
                        {selectedEvent.title}
                      </div>
                      {wide && hasMultiOutcomes && (
                        <div
                          style={{ fontSize: 11, color: "#64D9E7", fontWeight: 600, marginTop: 2 }}
                        >
                          {activeEventMarket.title}
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Multi-Outcome Switcher Pills (compact view only; wide view uses the dedicated right Outcomes rail) */}
                  {!wide && hasMultiOutcomes && (
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 5,
                        overflowX: "auto",
                        scrollbarWidth: "none",
                        paddingRight: selectedEvent.markets.length > 2 ? 14 : 0,
                        WebkitMaskImage:
                          selectedEvent.markets.length > 2
                            ? "linear-gradient(to right, #000 0%, #000 calc(100% - 20px), transparent 100%)"
                            : undefined,
                        maskImage:
                          selectedEvent.markets.length > 2
                            ? "linear-gradient(to right, #000 0%, #000 calc(100% - 20px), transparent 100%)"
                            : undefined,
                      }}
                    >
                      {selectedEvent.markets.slice(0, 8).map((m) => {
                        const active = m.marketId === activeEventMarket.marketId;
                        return (
                          <button
                            key={m.marketId}
                            type="button"
                            className={`cal-lg-chip cal-tabular ${active ? "cal-lg-chip--cyan" : ""}`}
                            style={{
                              height: 26,
                              padding: "0 9px",
                              fontSize: 11,
                              flexShrink: 0,
                              gap: 5,
                            }}
                            onClick={() => {
                              setSelectedMarketId(m.marketId);
                              setQuote(null);
                            }}
                          >
                            <span
                              style={{
                                maxWidth: 120,
                                overflow: "hidden",
                                textOverflow: "ellipsis",
                              }}
                            >
                              {m.title}
                            </span>
                            <strong style={{ color: active ? "#64D9E7" : "#8B93A1" }}>
                              {formatCents(m.yesPriceUsd)}
                            </strong>
                          </button>
                        );
                      })}
                    </div>
                  )}

                  {/* Tactile YES / NO Cards */}
                  <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
                    <button
                      type="button"
                      className={`cal-predict-side ${eventIsYes ? "cal-predict-side--up" : ""}`}
                      onClick={() => setEventIsYes(true)}
                      style={{
                        padding: "11px 11px 10px",
                        borderRadius: 14,
                        border: eventIsYes
                          ? "1px solid rgba(196,245,100,0.62)"
                          : "1px solid rgba(255,255,255,0.09)",
                        background: eventIsYes
                          ? "radial-gradient(120% 100% at 15% 0%, rgba(196,245,100,0.22), rgba(18,24,18,0.55) 75%)"
                          : "rgba(255,255,255,0.03)",
                        boxShadow: eventIsYes
                          ? "inset 0 1px 0 rgba(255,255,255,0.26), 0 8px 20px rgba(196,245,100,0.12)"
                          : "inset 0 1px 0 rgba(255,255,255,0.08)",
                        display: "flex",
                        flexDirection: "column",
                        alignItems: "flex-start",
                        gap: 4,
                        textAlign: "left",
                      }}
                    >
                      <div
                        style={{
                          width: "100%",
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                        }}
                      >
                        <span
                          style={{
                            display: "inline-flex",
                            alignItems: "center",
                            gap: 3,
                            fontSize: 12,
                            fontWeight: 700,
                            color: eventIsYes ? "#C4F564" : "#B7C0CE",
                          }}
                        >
                          <Check size={13} />
                          YES
                        </span>
                        <span
                          className="cal-tabular"
                          style={{ fontSize: 11, color: "#8B93A1", fontWeight: 600 }}
                        >
                          {activeEventMarket.yesMultiplier
                            ? `${activeEventMarket.yesMultiplier.toFixed(2)}×`
                            : "—"}
                        </span>
                      </div>
                      <div
                        className="cal-tabular"
                        style={{
                          fontSize: 19,
                          fontWeight: 700,
                          letterSpacing: "-0.02em",
                          color: eventIsYes ? "#C4F564" : "#F5F7FA",
                        }}
                      >
                        {formatCents(evYesOdds)}
                      </div>
                    </button>

                    <button
                      type="button"
                      className={`cal-predict-side ${!eventIsYes ? "cal-predict-side--down" : ""}`}
                      onClick={() => setEventIsYes(false)}
                      style={{
                        padding: "11px 11px 10px",
                        borderRadius: 14,
                        border: !eventIsYes
                          ? "1px solid rgba(255,118,107,0.62)"
                          : "1px solid rgba(255,255,255,0.09)",
                        background: !eventIsYes
                          ? "radial-gradient(120% 100% at 85% 0%, rgba(255,118,107,0.22), rgba(26,16,18,0.58) 75%)"
                          : "rgba(255,255,255,0.03)",
                        boxShadow: !eventIsYes
                          ? "inset 0 1px 0 rgba(255,255,255,0.22), 0 8px 20px rgba(255,118,107,0.14)"
                          : "inset 0 1px 0 rgba(255,255,255,0.08)",
                        display: "flex",
                        flexDirection: "column",
                        alignItems: "flex-start",
                        gap: 4,
                        textAlign: "left",
                      }}
                    >
                      <div
                        style={{
                          width: "100%",
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                        }}
                      >
                        <span
                          style={{
                            display: "inline-flex",
                            alignItems: "center",
                            gap: 3,
                            fontSize: 12,
                            fontWeight: 700,
                            color: !eventIsYes ? "#FF766B" : "#B7C0CE",
                          }}
                        >
                          <X size={13} />
                          NO
                        </span>
                        <span
                          className="cal-tabular"
                          style={{ fontSize: 11, color: "#8B93A1", fontWeight: 600 }}
                        >
                          {activeEventMarket.noMultiplier
                            ? `${activeEventMarket.noMultiplier.toFixed(2)}×`
                            : "—"}
                        </span>
                      </div>
                      <div
                        className="cal-tabular"
                        style={{
                          fontSize: 19,
                          fontWeight: 700,
                          letterSpacing: "-0.02em",
                          color: !eventIsYes ? "#FF766B" : "#F5F7FA",
                        }}
                      >
                        {formatCents(evNoOdds)}
                      </div>
                    </button>
                  </div>

                  {/* Dual-Tone Probability Split Bar */}
                  <SpringOddsBar pct={evYesPct} />

                  {renderStakeRow(estEventPayout)}
                </div>

                {(validationError ||
                  gasBlocker ||
                  (insufficientFunds && attemptedInsufficient)) && (
                  <div
                    style={{
                      fontSize: 11,
                      color: insufficientFunds && attemptedInsufficient ? "#FF766B" : "#F5B942",
                      textAlign: "center",
                      marginTop: -4,
                      marginBottom: -4,
                    }}
                  >
                    {validationError ??
                      gasBlocker ??
                      `Insufficient funds ($${Math.max(0, knownPredictBalance ?? 0).toFixed(2)} USDC available).`}
                  </div>
                )}

                <SlideToConfirm
                  label={
                    hasWallet
                      ? `Slide to Buy ${eventIsYes ? "YES" : "NO"} · $${
                          Number.isFinite(parsedAmount) && parsedAmount > 0
                            ? Math.round(parsedAmount)
                            : "—"
                        }`
                      : "Connect wallet to predict"
                  }
                  tint={eventIsYes ? "#C4F564" : "#FF766B"}
                  onTint={eventIsYes ? "#070A06" : "#FFFFFF"}
                  enabled={
                    hasWallet &&
                    !validationError &&
                    !gasBlocker &&
                    !insufficientFunds &&
                    !submitting
                  }
                  working={submitting}
                  onConfirm={() => void executePrediction()}
                  onDisabledAttempt={() => {
                    if (insufficientFunds) setAttemptedInsufficient(true);
                  }}
                />
              </div>
            );

            if (!wide) return ticketColumn;

            return (
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "minmax(0, 1.22fr) minmax(195px, 0.78fr)",
                  gap: 11,
                  alignItems: "start",
                }}
              >
                {ticketColumn}

                {/* Right Rail (Wide): All Outcomes selector OR quick-switch Other Markets */}
                <div
                  className="cal-lg-card"
                  style={{
                    padding: "11px 11px 10px",
                    display: "flex",
                    flexDirection: "column",
                    gap: 7,
                    minWidth: 0,
                  }}
                >
                  {hasMultiOutcomes ? (
                    <>
                      <div
                        style={{
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                        }}
                      >
                        <span
                          style={{
                            fontSize: 10,
                            fontWeight: 700,
                            letterSpacing: "0.07em",
                            color: "#8B93A1",
                          }}
                        >
                          OUTCOMES
                        </span>
                        <span className="cal-tabular" style={{ fontSize: 10, color: "#6E7582" }}>
                          {selectedEvent.markets.length}
                        </span>
                      </div>
                      <div
                        className="cal-scroll"
                        style={{
                          display: "flex",
                          flexDirection: "column",
                          gap: 4,
                          maxHeight: 280,
                          overflowY: "auto",
                        }}
                      >
                        {selectedEvent.markets.slice(0, 16).map((m) => {
                          const active = m.marketId === activeEventMarket.marketId;
                          return (
                            <button
                              key={m.marketId}
                              type="button"
                              onClick={() => {
                                setSelectedMarketId(m.marketId);
                                setQuote(null);
                              }}
                              style={{
                                display: "flex",
                                alignItems: "center",
                                justifyContent: "space-between",
                                gap: 8,
                                width: "100%",
                                padding: "6px 8px",
                                borderRadius: 9,
                                border: active
                                  ? "1px solid rgba(100,217,231,0.42)"
                                  : "1px solid rgba(255,255,255,0.06)",
                                background: active
                                  ? "rgba(100,217,231,0.09)"
                                  : "rgba(255,255,255,0.03)",
                                textAlign: "left",
                                cursor: "pointer",
                              }}
                            >
                              <span
                                style={{
                                  fontSize: 11.5,
                                  fontWeight: 600,
                                  color: active ? "#FFFFFF" : "#D6DCE6",
                                  overflow: "hidden",
                                  textOverflow: "ellipsis",
                                  whiteSpace: "nowrap",
                                  minWidth: 0,
                                }}
                              >
                                {m.title}
                              </span>
                              <span
                                className="cal-tabular"
                                style={{
                                  fontSize: 10.5,
                                  fontWeight: 700,
                                  color: active ? "#64D9E7" : "#C4F564",
                                  flexShrink: 0,
                                }}
                              >
                                {formatCents(m.yesPriceUsd)}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    </>
                  ) : (
                    <>
                      <span
                        style={{
                          fontSize: 10,
                          fontWeight: 700,
                          letterSpacing: "0.07em",
                          color: "#8B93A1",
                        }}
                      >
                        MORE {activeCategoryLabel.toUpperCase()}
                      </span>
                      <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
                        {otherEvents.map((ev) => (
                          <button
                            key={ev.eventId}
                            type="button"
                            onClick={() => openEventTicket(ev)}
                            style={{
                              display: "flex",
                              alignItems: "center",
                              gap: 7,
                              width: "100%",
                              padding: "6px 7px",
                              borderRadius: 9,
                              border: "1px solid rgba(255,255,255,0.06)",
                              background: "rgba(255,255,255,0.03)",
                              textAlign: "left",
                              cursor: "pointer",
                            }}
                          >
                            <EventThumb imageUrl={ev.imageUrl} category={ev.category} size={22} />
                            <span
                              style={{
                                flex: 1,
                                minWidth: 0,
                                fontSize: 11,
                                fontWeight: 600,
                                color: "#D6DCE6",
                                overflow: "hidden",
                                textOverflow: "ellipsis",
                                whiteSpace: "nowrap",
                              }}
                            >
                              {ev.title}
                            </span>
                          </button>
                        ))}
                      </div>
                    </>
                  )}
                </div>
              </div>
            );
          })()}
      </animated.div>

      {/* 3. Compact Profile Summary + Active / Claimable Positions Strip */}
      {(() => {
        const hasProfileHistory = Boolean(
          profile &&
          (profile.predictionsCount > 0 ||
            profile.trades > 0 ||
            Math.abs(profile.realizedPnlUsd) >= 0.01),
        );

        if (!hasProfileHistory && positions.length === 0) return null;

        return (
          <div
            className="cal-lg-card"
            style={{
              padding: "9px 11px",
              display: "flex",
              flexDirection: "column",
              gap: 6,
            }}
          >
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
                flexWrap: "wrap",
              }}
            >
              <span
                style={{
                  fontSize: 10,
                  fontWeight: 700,
                  color: "#7C8594",
                  letterSpacing: "0.06em",
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 6,
                }}
              >
                <span>
                  {positions.length > 0
                    ? `OPEN PREDICTIONS · ${positions.length}`
                    : "JUPITER STATS"}
                </span>
                {claimableCount > 0 && (
                  <span
                    className="cal-tabular"
                    style={{
                      padding: "1px 6px",
                      borderRadius: 999,
                      background: "rgba(196, 245, 100, 0.14)",
                      border: "1px solid rgba(196, 245, 100, 0.42)",
                      color: "#C4F564",
                      fontSize: 9.5,
                      fontWeight: 700,
                      letterSpacing: "0.02em",
                    }}
                  >
                    {claimableCount} to claim
                  </span>
                )}
              </span>

              {hasProfileHistory && profile && (
                <span
                  className="cal-tabular"
                  style={{
                    fontSize: 10.5,
                    fontWeight: 600,
                    color: "#8B93A1",
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 6,
                  }}
                >
                  {profile.winRatePct !== null && (
                    <span>Win {Math.round(profile.winRatePct)}%</span>
                  )}
                  <span
                    style={{
                      fontWeight: 700,
                      color:
                        profile.realizedPnlUsd > 0
                          ? "#C4F564"
                          : profile.realizedPnlUsd < 0
                            ? "#FF766B"
                            : "#A5AEBB",
                    }}
                  >
                    {profile.realizedPnlUsd >= 0 ? "+" : "-"}$
                    {Math.abs(profile.realizedPnlUsd).toFixed(2)}
                  </span>
                </span>
              )}
            </div>

            {positionTransitions((anim, p) => {
              const positive = (p.pnlUsd ?? 0) >= 0;
              const isClaimingThis = claimingId === p.id;
              return (
                <animated.div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                    fontSize: 11,
                    opacity: anim.opacity,
                    transform: anim.y.to((y) => `translate3d(0, ${y}px, 0)`),
                  }}
                >
                  <span
                    style={{
                      color: "#D6DCE6",
                      fontWeight: 600,
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                      minWidth: 0,
                    }}
                  >
                    {p.outcomeLabel} · {p.eventTitle}
                  </span>

                  {p.claimable && p.positionPubkey ? (
                    <button
                      type="button"
                      className="cal-pill-btn cal-btn-primary cal-tabular"
                      disabled={claimingId !== null || submitting}
                      onClick={() => void executeClaim(p)}
                      style={{
                        height: 22,
                        padding: "0 9px",
                        fontSize: 10.5,
                        fontWeight: 700,
                        flexShrink: 0,
                      }}
                    >
                      {isClaimingThis
                        ? "Claiming…"
                        : p.payoutUsd > 0
                          ? `Claim $${p.payoutUsd.toFixed(2)}`
                          : "Claim"}
                    </button>
                  ) : (
                    <span
                      className="cal-tabular"
                      style={{
                        fontWeight: 700,
                        color: p.pnlUsd === null ? "#A5AEBB" : positive ? "#C4F564" : "#FF766B",
                        flexShrink: 0,
                      }}
                    >
                      ${(p.currentValueUsd > 0 ? p.currentValueUsd : p.costUsd).toFixed(2)}
                    </span>
                  )}
                </animated.div>
              );
            })}
          </div>
        );
      })()}

      {/* 4. Minimal Footer */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          fontSize: 11,
          color: "#7C8594",
          padding: "0 4px",
        }}
      >
        <span className="cal-tabular">
          {knownPredictBalance !== null
            ? `USDC $${Math.max(0, knownPredictBalance).toFixed(2)} · Jupiter`
            : "Powered by Jupiter"}
        </span>
        <a
          href={footerLink}
          target="_blank"
          rel="noopener noreferrer"
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 4,
            fontSize: 11,
            fontWeight: 600,
            color: "#64D9E7",
            textDecoration: "none",
          }}
        >
          <span>Jupiter</span>
          <ExternalLink size={11} />
        </a>
      </div>
    </div>
  );
};
