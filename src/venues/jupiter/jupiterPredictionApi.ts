import { JUPITER_PREDICTION_API_BASE, SOLANA_USDC_MINT } from "../../shared/endpoints";
import { normalizeBaseSymbol } from "../../shared/roomReducer";

export { JUPITER_PREDICTION_API_BASE, SOLANA_USDC_MINT };
export const JUPITER_MIN_DEPOSIT_USD = 5;
const QUOTE_DUMMY_PUBKEY = "11111111111111111111111111111111";

export type JupiterEventCategory = "trending" | "world" | "sports" | "macro" | "culture" | "tech";

export const JUPITER_EVENT_CATEGORY_API_MAP: Record<JupiterEventCategory, string> = {
  trending: "all",
  world: "politics",
  sports: "sports",
  macro: "economics",
  culture: "culture",
  tech: "tech",
};

export interface Jupiter5mRound {
  eventId: string;
  symbol: string;
  title: string;
  slug: string;
  beginAtSec: number;
  closeTimeSec: number;
  durationSec: number;
  volumeUsd: number;
  upMarketId: string;
  upPriceUsd: number;
  upMultiplier: number | null;
  downMarketId: string;
  downPriceUsd: number;
  downMultiplier: number | null;
  jupiterUrl: string;
}

export interface JupiterEventMarket {
  marketId: string;
  title: string;
  yesPriceUsd: number;
  noPriceUsd: number;
  yesMultiplier: number | null;
  noMultiplier: number | null;
  volumeUsd: number;
  closeTimeSec: number | null;
}

export interface JupiterPredictionEvent {
  eventId: string;
  category: string;
  subcategory: string;
  title: string;
  slug: string;
  imageUrl: string | null;
  volumeUsd: number;
  closeTimeSec: number | null;
  isBinary: boolean;
  markets: JupiterEventMarket[];
  totalOpenMarkets: number;
  jupiterUrl: string;
}

export interface JupiterOrderQuote {
  marketId: string;
  contractsDecimal: number;
  avgPriceUsd: number;
  costUsd: number;
  payoutUsd: number;
  feeUsd: number;
  multiplier: number | null;
}

export interface JupiterOrderBuildResult {
  quote: JupiterOrderQuote;
  transactionBase64: string | null;
  executionContext: unknown;
  externalOrderId: string | null;
}

export interface JupiterExecuteResult {
  signature: string | null;
  status: string;
  raw: unknown;
}

export interface JupiterOpenPosition {
  id: string;
  positionPubkey: string;
  ownerPubkey: string;
  marketId: string;
  eventTitle: string;
  outcomeLabel: string;
  contracts: number;
  costUsd: number;
  currentValueUsd: number;
  pnlUsd: number | null;
  closeTimeSec: number | null;
  claimable: boolean;
  settled: boolean;
  payoutUsd: number;
}

export interface JupiterTradingStatus {
  tradingActive: boolean;
  reason: string | null;
}

export interface JupiterProfileSummary {
  ownerPubkey: string;
  realizedPnlUsd: number;
  totalVolumeUsd: number;
  predictionsCount: number;
  correctPredictions: number;
  wrongPredictions: number;
  trades: number;
  wins: number;
  winRatePct: number | null;
  totalActiveContracts: number;
  totalPositionsValueUsd: number;
}

export interface JupiterClaimBuildResult {
  positionPubkey: string;
  transactionBase64: string | null;
  executionContext: unknown;
  payoutUsd: number | null;
}

export interface RawJupiterEvent {
  eventId?: string;
  isActive?: boolean;
  isLive?: boolean;
  category?: string;
  subcategory?: string;
  tags?: string[];
  volumeUsd?: string | number;
  beginAt?: string | number;
  metadata?: {
    slug?: string;
    title?: string;
    imageUrl?: string;
    closeTime?: string | number;
  };
  markets?: Array<{
    provider?: string;
    marketId?: string;
    status?: string;
    title?: string;
    metadata?: {
      title?: string;
      closeTime?: number | string;
    };
    openTime?: number;
    closeTime?: number;
    pricing?: {
      buyYesPriceUsd?: number | string | null;
      sellYesPriceUsd?: number | string | null;
      buyNoPriceUsd?: number | string | null;
      sellNoPriceUsd?: number | string | null;
      volume?: number | string | null;
    } | null;
  }>;
}

/**
 * Normalizes Jupiter Prediction prices: API returns micro-USD integers (e.g. 540000 = $0.54)
 * or occasionally decimal USD values (<= 1.5). Always returns dollars in [0, 1].
 */
export function normalizeJupiterMicroUsd(raw: number | string | null | undefined): number {
  const num = Number(raw ?? 0);
  if (!Number.isFinite(num) || num <= 0) return 0;
  return num > 1.5 ? num / 1_000_000 : num;
}

export function normalizeJupiterAmountMicroUsd(raw: number | string | null | undefined): number {
  const num = Number(raw ?? 0);
  if (!Number.isFinite(num) || num <= 0) return 0;
  return num / 1_000_000;
}

export function normalizeJupiterSignedMicroUsd(raw: number | string | null | undefined): number {
  const num = Number(raw ?? 0);
  if (!Number.isFinite(num) || num === 0) return 0;
  return num / 1_000_000;
}

function parseTimestampSec(raw: string | number | null | undefined): number | null {
  if (raw === null || raw === undefined || raw === "") return null;
  if (typeof raw === "number") {
    if (!Number.isFinite(raw) || raw <= 0) return null;
    return raw > 1e12 ? Math.floor(raw / 1000) : Math.floor(raw);
  }
  const asNum = Number(raw);
  if (Number.isFinite(asNum) && asNum > 0) {
    return asNum > 1e12 ? Math.floor(asNum / 1000) : Math.floor(asNum);
  }
  const ms = Date.parse(raw);
  return Number.isFinite(ms) && ms > 0 ? Math.floor(ms / 1000) : null;
}

function inferRoundSymbol(ev: RawJupiterEvent): string {
  const sub = ev.subcategory?.trim();
  if (sub && sub.length <= 12) {
    const norm = normalizeBaseSymbol(sub);
    if (norm) return norm;
  }
  const slug = ev.metadata?.slug?.toLowerCase() ?? "";
  const slugMatch = slug.match(/^([a-z0-9]{2,10})-updown-/);
  if (slugMatch) return slugMatch[1].toUpperCase();

  const title = (ev.metadata?.title ?? "").toLowerCase();
  if (title.includes("solana")) return "SOL";
  if (title.includes("bitcoin")) return "BTC";
  if (title.includes("ethereum")) return "ETH";
  if (title.includes("hyperliquid")) return "HYPE";
  if (title.includes("dogecoin")) return "DOGE";
  if (title.includes("bnb")) return "BNB";
  if (title.includes("xrp")) return "XRP";
  return "CRYPTO";
}

function isShortCryptoUpDownEvent(ev: RawJupiterEvent): boolean {
  const tags = (ev.tags ?? []).map((t) => t.toLowerCase());
  if (tags.includes("5m") || tags.includes("15m")) return true;
  const slug = (ev.metadata?.slug ?? "").toLowerCase();
  if (slug.includes("-updown-5m-") || slug.includes("-updown-15m-")) return true;
  return false;
}

function isFiveMinuteEvent(ev: RawJupiterEvent, beginAtSec: number, closeTimeSec: number): boolean {
  const tags = (ev.tags ?? []).map((t) => t.toLowerCase());
  if (tags.includes("5m")) return true;
  const slug = (ev.metadata?.slug ?? "").toLowerCase();
  if (slug.includes("-5m-")) return true;
  const duration = closeTimeSec - beginAtSec;
  return duration >= 240 && duration <= 360;
}

/**
 * Parses raw Jupiter `GET /prediction/v1/events` records into active 5-minute Up/Down rounds.
 */
export function parseJupiter5mRounds(
  events: RawJupiterEvent[],
  nowSec: number = Math.floor(Date.now() / 1000),
): Jupiter5mRound[] {
  const rounds: Jupiter5mRound[] = [];

  for (const ev of events) {
    if (!ev.eventId || !Array.isArray(ev.markets) || ev.markets.length < 2) continue;

    const upMarket = ev.markets.find((m) => (m.title ?? "").trim().toLowerCase() === "up");
    const downMarket = ev.markets.find((m) => (m.title ?? "").trim().toLowerCase() === "down");
    if (!upMarket?.marketId || !downMarket?.marketId) continue;
    if (upMarket.status && upMarket.status !== "open") continue;
    if (downMarket.status && downMarket.status !== "open") continue;

    const closeTimeSec = Number(upMarket.closeTime ?? downMarket.closeTime ?? 0);
    if (!Number.isFinite(closeTimeSec) || closeTimeSec <= nowSec) continue;

    const parsedBegin = Number(ev.beginAt ?? 0);
    const beginAtSec =
      Number.isFinite(parsedBegin) && parsedBegin > 0
        ? Math.floor(parsedBegin)
        : closeTimeSec - 300;

    if (!isFiveMinuteEvent(ev, beginAtSec, closeTimeSec)) continue;

    const upPriceUsd = normalizeJupiterMicroUsd(upMarket.pricing?.buyYesPriceUsd);
    const downPriceUsd = normalizeJupiterMicroUsd(downMarket.pricing?.buyYesPriceUsd);

    const slug = ev.metadata?.slug ?? "";
    const symbol = inferRoundSymbol(ev);

    rounds.push({
      eventId: ev.eventId,
      symbol,
      title: ev.metadata?.title || `${symbol} Up or Down (5m)`,
      slug,
      beginAtSec,
      closeTimeSec,
      durationSec: Math.max(60, closeTimeSec - beginAtSec),
      volumeUsd: normalizeJupiterAmountMicroUsd(ev.volumeUsd),
      upMarketId: upMarket.marketId,
      upPriceUsd,
      upMultiplier: upPriceUsd > 0.005 ? 1 / upPriceUsd : null,
      downMarketId: downMarket.marketId,
      downPriceUsd,
      downMultiplier: downPriceUsd > 0.005 ? 1 / downPriceUsd : null,
      jupiterUrl: slug
        ? `https://jup.ag/prediction/${encodeURIComponent(slug)}`
        : "https://jup.ag/prediction",
    });
  }

  // Deduplicate by symbol keeping the soonest still-open 5m round per asset
  const bySymbol = new Map<string, Jupiter5mRound>();
  for (const r of rounds) {
    const existing = bySymbol.get(r.symbol);
    if (!existing || r.closeTimeSec < existing.closeTimeSec) {
      bySymbol.set(r.symbol, r);
    }
  }

  const order = ["SOL", "BTC", "ETH", "HYPE", "DOGE", "BNB", "XRP"];
  return Array.from(bySymbol.values()).sort((a, b) => {
    const ia = order.indexOf(a.symbol);
    const ib = order.indexOf(b.symbol);
    if (ia !== -1 && ib !== -1) return ia - ib;
    if (ia !== -1) return -1;
    if (ib !== -1) return 1;
    return a.symbol.localeCompare(b.symbol);
  });
}

/**
 * Parses raw Jupiter `GET /prediction/v1/events` or `/events/search` records into
 * clean real-world prediction events (News, World, Sports, Macro, Culture, Tech).
 * Sorts open markets by liquidity/volume descending so main moneylines & top outcomes surface first.
 */
export function parseJupiterEvents(
  rawEvents: RawJupiterEvent[],
  nowSec: number = Math.floor(Date.now() / 1000),
): JupiterPredictionEvent[] {
  const out: JupiterPredictionEvent[] = [];

  for (const ev of rawEvents) {
    if (!ev.eventId || !Array.isArray(ev.markets) || ev.markets.length === 0) continue;
    if (isShortCryptoUpDownEvent(ev)) continue;

    const title = (ev.metadata?.title ?? "").trim();
    if (!title) continue;

    const openMarkets: JupiterEventMarket[] = [];
    for (const m of ev.markets) {
      if (!m.marketId) continue;
      if (m.status && m.status !== "open") continue;

      const mClose = parseTimestampSec(m.closeTime ?? m.metadata?.closeTime);
      if (mClose !== null && mClose <= nowSec) continue;

      const rawYes = normalizeJupiterMicroUsd(m.pricing?.buyYesPriceUsd);
      const rawNo = normalizeJupiterMicroUsd(m.pricing?.buyNoPriceUsd);
      const yesPriceUsd =
        rawYes > 0 ? Math.min(0.999, rawYes) : rawNo > 0 ? Math.max(0.001, 1 - rawNo) : 0;
      const noPriceUsd =
        rawNo > 0 ? Math.min(0.999, rawNo) : yesPriceUsd > 0 ? Math.max(0.001, 1 - yesPriceUsd) : 0;

      if (yesPriceUsd <= 0 && noPriceUsd <= 0) continue;

      // Pricing volume in Jupiter's event markets is reported in USD (not micro-USD).
      const marketVol = Number(m.pricing?.volume ?? 0);
      const volumeUsd = Number.isFinite(marketVol) && marketVol > 0 ? marketVol : 0;
      const mTitle = (m.title ?? m.metadata?.title ?? "").trim() || title;

      openMarkets.push({
        marketId: m.marketId,
        title: mTitle,
        yesPriceUsd,
        noPriceUsd,
        yesMultiplier: yesPriceUsd > 0.005 ? 1 / yesPriceUsd : null,
        noMultiplier: noPriceUsd > 0.005 ? 1 / noPriceUsd : null,
        volumeUsd,
        closeTimeSec: mClose,
      });
    }

    if (openMarkets.length === 0) continue;

    // Prioritize liquid, two-sided markets over illiquid 99c/0-vol prop stubs
    const scoreMarket = (m: JupiterEventMarket): number => {
      const twoSided =
        m.yesPriceUsd > 0.005 &&
        m.yesPriceUsd < 0.985 &&
        m.noPriceUsd > 0.005 &&
        m.noPriceUsd < 0.995;
      return (twoSided ? 1e12 : 0) + m.volumeUsd;
    };
    openMarkets.sort((a, b) => scoreMarket(b) - scoreMarket(a));

    // Deduplicate identical outcome titles (e.g. sports main line vs sub-prop with same team name)
    const deduped: JupiterEventMarket[] = [];
    const seenTitles = new Set<string>();
    for (const m of openMarkets) {
      const key = m.title.toLowerCase();
      if (seenTitles.has(key)) continue;
      seenTitles.add(key);
      deduped.push(m);
    }

    const totalOpenMarkets = deduped.length;
    const cappedMarkets = deduped.slice(0, 12);
    const slug = ev.metadata?.slug ?? "";
    const eventClose =
      parseTimestampSec(ev.metadata?.closeTime) ?? cappedMarkets[0]?.closeTimeSec ?? null;
    const imageUrl =
      typeof ev.metadata?.imageUrl === "string" && ev.metadata.imageUrl.startsWith("https://")
        ? ev.metadata.imageUrl
        : null;

    out.push({
      eventId: ev.eventId,
      category: (ev.category ?? "all").toLowerCase(),
      subcategory: (ev.subcategory ?? "").toLowerCase(),
      title,
      slug,
      imageUrl,
      volumeUsd: normalizeJupiterAmountMicroUsd(ev.volumeUsd),
      closeTimeSec: eventClose,
      isBinary: totalOpenMarkets === 1,
      markets: cappedMarkets,
      totalOpenMarkets,
      jupiterUrl: slug
        ? `https://jup.ag/prediction/${encodeURIComponent(slug)}`
        : "https://jup.ag/prediction",
    });
  }

  return out;
}

function buildHeaders(apiKey?: string, json = false): Record<string, string> {
  const headers: Record<string, string> = { Accept: "application/json" };
  if (json) headers["Content-Type"] = "application/json";
  const cleanKey = apiKey?.trim();
  if (cleanKey) headers["x-api-key"] = cleanKey;
  return headers;
}

export async function fetchJupiter5mRounds(apiKey?: string): Promise<Jupiter5mRound[]> {
  const url = `${JUPITER_PREDICTION_API_BASE}/events?category=crypto&filter=live&includeMarkets=true&limit=40`;
  const res = await fetch(url, { headers: buildHeaders(apiKey) });
  if (!res.ok) {
    throw new Error(`Jupiter Prediction API error (${res.status})`);
  }
  const data = (await res.json()) as { data?: RawJupiterEvent[] };
  return parseJupiter5mRounds(data.data ?? []);
}

export async function fetchJupiterEvents(params: {
  category: JupiterEventCategory;
  query?: string;
  apiKey?: string;
  limit?: number;
}): Promise<JupiterPredictionEvent[]> {
  const q = params.query?.trim();
  const limit = params.limit ?? (params.category === "sports" ? 10 : 12);
  const url = q
    ? `${JUPITER_PREDICTION_API_BASE}/events/search?query=${encodeURIComponent(q)}&includeMarkets=true&limit=${limit}`
    : `${JUPITER_PREDICTION_API_BASE}/events?category=${encodeURIComponent(
        JUPITER_EVENT_CATEGORY_API_MAP[params.category] ?? "all",
      )}&filter=trending&includeMarkets=true&limit=${limit}`;

  const res = await fetch(url, { headers: buildHeaders(params.apiKey) });
  if (!res.ok) {
    throw new Error(`Jupiter Prediction API error (${res.status})`);
  }
  const data = (await res.json()) as { data?: RawJupiterEvent[] };
  return parseJupiterEvents(data.data ?? []);
}

export async function buildJupiterOrder(params: {
  ownerPubkey?: string;
  marketId: string;
  isYes?: boolean;
  depositUsd: number;
  apiKey?: string;
}): Promise<JupiterOrderBuildResult> {
  const amountUsd = Math.max(JUPITER_MIN_DEPOSIT_USD, params.depositUsd);
  const depositAmount = String(Math.round(amountUsd * 1_000_000));
  const ownerPubkey = params.ownerPubkey?.trim() || QUOTE_DUMMY_PUBKEY;
  const isYes = params.isYes ?? true;

  const res = await fetch(`${JUPITER_PREDICTION_API_BASE}/orders`, {
    method: "POST",
    headers: buildHeaders(params.apiKey, true),
    body: JSON.stringify({
      ownerPubkey,
      marketId: params.marketId,
      isYes,
      isBuy: true,
      depositAmount,
      depositMint: SOLANA_USDC_MINT,
    }),
  });

  const payload = (await res.json().catch(() => ({}))) as {
    error?: string;
    message?: string;
    transaction?: string | null;
    externalOrderId?: string | null;
    execution?: { context?: unknown } | null;
    order?: {
      marketId?: string;
      contractsDecimal?: string | number;
      contracts?: string | number;
      newAvgPriceUsd?: string | number;
      maxBuyPriceUsd?: string | number;
      orderCostUsd?: string | number;
      payoutUsd?: string | number;
      newPayoutUsd?: string | number;
      estimatedTotalFeeUsd?: string | number;
    } | null;
  };

  if (!res.ok) {
    throw new Error(payload.message || payload.error || `Jupiter order failed (${res.status})`);
  }

  const ord = payload.order ?? {};
  const contractsDecimal = Number(ord.contractsDecimal ?? ord.contracts ?? 0);
  const avgPriceUsd = normalizeJupiterMicroUsd(ord.newAvgPriceUsd ?? ord.maxBuyPriceUsd);
  const costUsd = normalizeJupiterAmountMicroUsd(ord.orderCostUsd) || amountUsd;
  const payoutUsd = normalizeJupiterAmountMicroUsd(ord.payoutUsd ?? ord.newPayoutUsd);
  const feeUsd = normalizeJupiterAmountMicroUsd(ord.estimatedTotalFeeUsd);

  return {
    quote: {
      marketId: ord.marketId || params.marketId,
      contractsDecimal: Number.isFinite(contractsDecimal) ? contractsDecimal : 0,
      avgPriceUsd,
      costUsd,
      payoutUsd,
      feeUsd,
      multiplier: costUsd > 0 && payoutUsd > 0 ? payoutUsd / costUsd : null,
    },
    transactionBase64:
      typeof payload.transaction === "string" && payload.transaction.length > 0
        ? payload.transaction
        : null,
    executionContext: payload.execution?.context ?? null,
    externalOrderId: payload.externalOrderId ?? null,
  };
}

export async function executeJupiterSignedOrder(params: {
  signedTransactionBase64: string;
  executionContext: unknown;
  apiKey?: string;
}): Promise<JupiterExecuteResult> {
  const res = await fetch(`${JUPITER_PREDICTION_API_BASE}/execute`, {
    method: "POST",
    headers: buildHeaders(params.apiKey, true),
    body: JSON.stringify({
      signedTransaction: params.signedTransactionBase64,
      context: params.executionContext,
    }),
  });

  const payload = (await res.json().catch(() => ({}))) as {
    signature?: string;
    txSignature?: string;
    status?: string;
    message?: string;
    error?: string;
  };

  if (!res.ok) {
    throw new Error(payload.message || payload.error || `Jupiter execute failed (${res.status})`);
  }

  return {
    signature: payload.signature ?? payload.txSignature ?? null,
    status: payload.status ?? "submitted",
    raw: payload,
  };
}

export async function fetchJupiterPositions(
  ownerPubkey: string,
  apiKey?: string,
): Promise<JupiterOpenPosition[]> {
  const clean = ownerPubkey.trim();
  if (!clean) return [];
  const res = await fetch(
    `${JUPITER_PREDICTION_API_BASE}/positions?ownerPubkey=${encodeURIComponent(clean)}`,
    { headers: buildHeaders(apiKey) },
  );
  if (!res.ok) return [];
  const data = (await res.json().catch(() => ({}))) as {
    data?: Array<{
      pubkey?: string;
      ownerPubkey?: string;
      marketId?: string;
      status?: string;
      claimable?: boolean;
      settled?: boolean;
      payoutUsd?: string | number;
      claimableAmountUsd?: string | number;
      claimableUsd?: string | number;
      eventMetadata?: { title?: string };
      marketMetadata?: { title?: string; closeTime?: number };
      contracts?: string | number;
      contractsDecimal?: string | number;
      totalCostUsd?: string | number;
      valueUsd?: string | number;
      pnlUsd?: string | number;
      isYes?: boolean;
    }>;
  };

  return (data.data ?? [])
    .map((p, i) => {
      const contracts = Number(p.contractsDecimal ?? p.contracts ?? 0);
      const safeContracts = Number.isFinite(contracts) ? contracts : 0;
      const costUsd = normalizeJupiterAmountMicroUsd(p.totalCostUsd);
      const currentValueUsd = normalizeJupiterAmountMicroUsd(p.valueUsd);
      const rawPnl =
        p.pnlUsd !== undefined && p.pnlUsd !== null
          ? normalizeJupiterSignedMicroUsd(p.pnlUsd)
          : null;
      const claimable = Boolean(p.claimable || p.status === "claimable");
      const settled = Boolean(p.settled || claimable || p.status === "settled");
      const explicitPayout = normalizeJupiterAmountMicroUsd(
        p.payoutUsd ?? p.claimableAmountUsd ?? p.claimableUsd,
      );
      const payoutUsd =
        explicitPayout > 0
          ? explicitPayout
          : claimable
            ? Math.max(currentValueUsd, safeContracts)
            : 0;
      const positionPubkey = (p.pubkey ?? "").trim();
      return {
        id: positionPubkey || `${p.marketId || "pos"}-${i}`,
        positionPubkey,
        ownerPubkey: (p.ownerPubkey ?? clean).trim() || clean,
        marketId: p.marketId || "",
        eventTitle: p.eventMetadata?.title || p.marketMetadata?.title || "Jupiter Prediction",
        outcomeLabel: p.marketMetadata?.title || (p.isYes === false ? "No" : "Yes"),
        contracts: safeContracts,
        costUsd,
        currentValueUsd,
        pnlUsd: rawPnl !== null && Number.isFinite(rawPnl) ? rawPnl : null,
        closeTimeSec: p.marketMetadata?.closeTime ? Number(p.marketMetadata.closeTime) : null,
        claimable,
        settled,
        payoutUsd,
      };
    })
    .filter((p) => p.claimable || p.contracts > 0 || p.costUsd > 0)
    .sort((a, b) => Number(b.claimable) - Number(a.claimable));
}

export async function fetchJupiterTradingStatus(apiKey?: string): Promise<JupiterTradingStatus> {
  const res = await fetch(`${JUPITER_PREDICTION_API_BASE}/trading-status`, {
    headers: buildHeaders(apiKey),
  });
  const payload = (await res.json().catch(() => ({}))) as {
    trading_active?: boolean;
    tradingActive?: boolean;
    reason?: string;
    message?: string;
    error?: string;
  };
  if (res.status === 403 || res.status === 451) {
    return {
      tradingActive: false,
      reason:
        payload.message ||
        payload.reason ||
        payload.error ||
        "Jupiter Predictions is unavailable in your region.",
    };
  }
  if (!res.ok) {
    throw new Error(
      payload.message || payload.error || `Jupiter trading status failed (${res.status})`,
    );
  }
  const active =
    typeof payload.trading_active === "boolean"
      ? payload.trading_active
      : typeof payload.tradingActive === "boolean"
        ? payload.tradingActive
        : true;
  return {
    tradingActive: active,
    reason: active
      ? null
      : payload.reason || payload.message || "Jupiter Predictions trading is temporarily paused.",
  };
}

export async function fetchJupiterProfile(
  ownerPubkey: string,
  apiKey?: string,
): Promise<JupiterProfileSummary | null> {
  const clean = ownerPubkey.trim();
  if (!clean) return null;
  const res = await fetch(`${JUPITER_PREDICTION_API_BASE}/profiles/${encodeURIComponent(clean)}`, {
    headers: buildHeaders(apiKey),
  });
  if (res.status === 404) return null;
  if (!res.ok) return null;
  const raw = (await res.json().catch(() => null)) as {
    ownerPubkey?: string;
    realizedPnlUsd?: string | number;
    totalVolumeUsd?: string | number;
    predictionsCount?: string | number;
    correctPredictions?: string | number;
    wrongPredictions?: string | number;
    trades?: string | number;
    wins?: string | number;
    totalActiveContracts?: string | number;
    totalActiveContractsDecimal?: string | number;
    totalPositionsValueUsd?: string | number;
  } | null;
  if (!raw || typeof raw !== "object") return null;

  const toInt = (val: string | number | undefined): number => {
    const n = Number(val ?? 0);
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
  };

  const predictionsCount = toInt(raw.predictionsCount);
  const correctPredictions = toInt(raw.correctPredictions);
  const wrongPredictions = toInt(raw.wrongPredictions);
  const trades = toInt(raw.trades);
  const wins = toInt(raw.wins);
  const settledTotal = correctPredictions + wrongPredictions;
  const winRatePct =
    settledTotal > 0
      ? Number(((correctPredictions / settledTotal) * 100).toFixed(1))
      : trades > 0 && wins <= trades
        ? Number(((wins / trades) * 100).toFixed(1))
        : null;

  const activeContracts = Number(raw.totalActiveContractsDecimal ?? raw.totalActiveContracts ?? 0);

  return {
    ownerPubkey: (raw.ownerPubkey ?? clean).trim() || clean,
    realizedPnlUsd: normalizeJupiterSignedMicroUsd(raw.realizedPnlUsd),
    totalVolumeUsd: normalizeJupiterAmountMicroUsd(raw.totalVolumeUsd),
    predictionsCount,
    correctPredictions,
    wrongPredictions,
    trades,
    wins,
    winRatePct,
    totalActiveContracts:
      Number.isFinite(activeContracts) && activeContracts > 0 ? activeContracts : 0,
    totalPositionsValueUsd: normalizeJupiterAmountMicroUsd(raw.totalPositionsValueUsd),
  };
}

export function mergeJupiterProfiles(
  profiles: Array<JupiterProfileSummary | null | undefined>,
): JupiterProfileSummary | null {
  const valid = profiles.filter((p): p is JupiterProfileSummary => Boolean(p));
  if (valid.length === 0) return null;
  if (valid.length === 1) return valid[0];

  const realizedPnlUsd = valid.reduce((sum, p) => sum + p.realizedPnlUsd, 0);
  const totalVolumeUsd = valid.reduce((sum, p) => sum + p.totalVolumeUsd, 0);
  const predictionsCount = valid.reduce((sum, p) => sum + p.predictionsCount, 0);
  const correctPredictions = valid.reduce((sum, p) => sum + p.correctPredictions, 0);
  const wrongPredictions = valid.reduce((sum, p) => sum + p.wrongPredictions, 0);
  const trades = valid.reduce((sum, p) => sum + p.trades, 0);
  const wins = valid.reduce((sum, p) => sum + p.wins, 0);
  const totalActiveContracts = valid.reduce((sum, p) => sum + p.totalActiveContracts, 0);
  const totalPositionsValueUsd = valid.reduce((sum, p) => sum + p.totalPositionsValueUsd, 0);

  const settledTotal = correctPredictions + wrongPredictions;
  const winRatePct =
    settledTotal > 0
      ? Number(((correctPredictions / settledTotal) * 100).toFixed(1))
      : trades > 0 && wins <= trades
        ? Number(((wins / trades) * 100).toFixed(1))
        : null;

  return {
    ownerPubkey: valid[0].ownerPubkey,
    realizedPnlUsd: Number(realizedPnlUsd.toFixed(6)),
    totalVolumeUsd: Number(totalVolumeUsd.toFixed(6)),
    predictionsCount,
    correctPredictions,
    wrongPredictions,
    trades,
    wins,
    winRatePct,
    totalActiveContracts,
    totalPositionsValueUsd: Number(totalPositionsValueUsd.toFixed(6)),
  };
}

export async function buildJupiterClaimTransaction(params: {
  positionPubkey: string;
  ownerPubkey: string;
  apiKey?: string;
}): Promise<JupiterClaimBuildResult> {
  const positionPubkey = params.positionPubkey.trim();
  const ownerPubkey = params.ownerPubkey.trim();
  if (!positionPubkey) throw new Error("Missing Jupiter position address to claim.");
  if (!ownerPubkey) throw new Error("Missing owner wallet address to claim.");

  const res = await fetch(
    `${JUPITER_PREDICTION_API_BASE}/positions/${encodeURIComponent(positionPubkey)}/claim`,
    {
      method: "POST",
      headers: buildHeaders(params.apiKey, true),
      body: JSON.stringify({ ownerPubkey }),
    },
  );

  const payload = (await res.json().catch(() => ({}))) as {
    transaction?: string | null;
    execution?: { context?: unknown } | null;
    payoutUsd?: string | number;
    claimableAmountUsd?: string | number;
    position?: { payoutUsd?: string | number; valueUsd?: string | number } | null;
    message?: string;
    error?: string;
  };

  if (!res.ok) {
    throw new Error(payload.message || payload.error || `Jupiter claim failed (${res.status})`);
  }

  const rawPayout =
    payload.payoutUsd ??
    payload.claimableAmountUsd ??
    payload.position?.payoutUsd ??
    payload.position?.valueUsd;
  const payoutUsd = rawPayout !== undefined ? normalizeJupiterAmountMicroUsd(rawPayout) : null;

  return {
    positionPubkey,
    transactionBase64:
      typeof payload.transaction === "string" && payload.transaction.length > 0
        ? payload.transaction
        : null,
    executionContext: payload.execution?.context ?? null,
    payoutUsd: payoutUsd && payoutUsd > 0 ? payoutUsd : null,
  };
}
