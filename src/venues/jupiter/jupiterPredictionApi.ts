import { normalizeBaseSymbol } from "../../shared/roomReducer";

export const JUPITER_PREDICTION_API_BASE = "https://api.jup.ag/prediction/v1";
export const SOLANA_USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
export const JUPITER_MIN_DEPOSIT_USD = 5;
const QUOTE_DUMMY_PUBKEY = "11111111111111111111111111111111";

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
  marketId: string;
  eventTitle: string;
  outcomeLabel: string;
  contracts: number;
  costUsd: number;
  currentValueUsd: number;
  pnlUsd: number | null;
  closeTimeSec: number | null;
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
    closeTime?: string;
  };
  markets?: Array<{
    provider?: string;
    marketId?: string;
    status?: string;
    title?: string;
    openTime?: number;
    closeTime?: number;
    pricing?: {
      buyYesPriceUsd?: number | string | null;
      sellYesPriceUsd?: number | string | null;
      buyNoPriceUsd?: number | string | null;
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
      Number.isFinite(parsedBegin) && parsedBegin > 0 ? Math.floor(parsedBegin) : closeTimeSec - 300;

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

export async function buildJupiter5mOrder(params: {
  ownerPubkey?: string;
  marketId: string;
  depositUsd: number;
  apiKey?: string;
}): Promise<JupiterOrderBuildResult> {
  const amountUsd = Math.max(JUPITER_MIN_DEPOSIT_USD, params.depositUsd);
  const depositAmount = String(Math.round(amountUsd * 1_000_000));
  const ownerPubkey = params.ownerPubkey?.trim() || QUOTE_DUMMY_PUBKEY;

  const res = await fetch(`${JUPITER_PREDICTION_API_BASE}/orders`, {
    method: "POST",
    headers: buildHeaders(params.apiKey, true),
    body: JSON.stringify({
      ownerPubkey,
      marketId: params.marketId,
      isYes: true,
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
    transactionBase64: typeof payload.transaction === "string" && payload.transaction.length > 0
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
      marketId?: string;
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
      const costUsd = normalizeJupiterAmountMicroUsd(p.totalCostUsd);
      const currentValueUsd = normalizeJupiterAmountMicroUsd(p.valueUsd);
      const rawPnl = p.pnlUsd !== undefined ? Number(p.pnlUsd) / 1_000_000 : null;
      return {
        id: p.pubkey || `${p.marketId || "pos"}-${i}`,
        marketId: p.marketId || "",
        eventTitle: p.eventMetadata?.title || p.marketMetadata?.title || "Jupiter 5m",
        outcomeLabel: p.marketMetadata?.title || (p.isYes === false ? "Down" : "Up"),
        contracts: Number(p.contractsDecimal ?? p.contracts ?? 0),
        costUsd,
        currentValueUsd,
        pnlUsd: rawPnl !== null && Number.isFinite(rawPnl) ? rawPnl : null,
        closeTimeSec: p.marketMetadata?.closeTime ? Number(p.marketMetadata.closeTime) : null,
      };
    })
    .filter((p) => p.contracts > 0 || p.costUsd > 0);
}
