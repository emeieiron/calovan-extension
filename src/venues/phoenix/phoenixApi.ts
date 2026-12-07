import { PHOENIX_API_BASE, PHOENIX_WS_URL } from "../../shared/endpoints";
import { computePositionRoePercent, normalizeBaseSymbol } from "../../shared/roomReducer";
import {
  TIMEFRAME_MS,
  type ChartTimeframe,
  type PhoenixCandle,
  type SyncedRoomPosition,
} from "../../shared/roomTypes";

export { PHOENIX_API_BASE, PHOENIX_WS_URL };

export interface PhoenixMarketMeta {
  symbol: string;
  displayName?: string;
  assetId: number;
  marketStatus: string;
  tickSize: number;
  baseLotsDecimals: number;
  maxLeverage: number;
  assetClass: string;
}

export interface PhoenixPositionInfo {
  symbol: string;
  isLong: boolean;
  entryPrice: number;
  sizeUnits: number;
  sizeLabel: string;
  leverage: number;
  roePercent: number | null;
  liquidationPrice: number | null;
}

export interface PhoenixTradeDeltaEvent {
  action: "opened" | "closed";
  symbol: string;
  isLong: boolean;
  price: number;
  leverage: number;
  pnlPercent?: number;
}

export function toPhoenixTimeframe(timeframe: ChartTimeframe): string {
  switch (timeframe) {
    case "ONE_MINUTE":
      return "1m";
    case "FIVE_MINUTES":
      return "5m";
    case "FIFTEEN_MINUTES":
      return "15m";
    case "THIRTY_MINUTES":
      return "30m";
    case "ONE_HOUR":
      return "1h";
    case "TWO_HOURS":
      return "2h";
    case "FOUR_HOURS":
      return "4h";
    case "EIGHT_HOURS":
      return "8h";
    case "TWELVE_HOURS":
      return "12h";
    case "ONE_DAY":
      return "1d";
    case "ONE_WEEK":
      return "1w";
    case "ONE_MONTH":
      return "1d";
  }
}

export function phoenixTicksToUsd(
  ticks: number,
  tickSize: number,
  baseLotsDecimals: number,
): number {
  if (!Number.isFinite(ticks) || !Number.isFinite(tickSize) || tickSize <= 0) return 0;
  // Phoenix quote precision is 1e6; base lot precision is 10^baseLotsDecimals
  const quotePerBaseLot = ticks * tickSize;
  const scale = Math.pow(10, 6 - baseLotsDecimals);
  return quotePerBaseLot / scale;
}

export function phoenixBaseLotsToUnits(lots: number, baseLotsDecimals: number): number {
  return lots / Math.pow(10, baseLotsDecimals);
}

let cachedMarkets: Map<string, PhoenixMarketMeta> | null = null;
let cachedMarketsAt = 0;

export async function fetchPhoenixMarkets(
  forceRefresh = false,
): Promise<Map<string, PhoenixMarketMeta>> {
  if (!forceRefresh && cachedMarkets && Date.now() - cachedMarketsAt < 5 * 60_000) {
    return cachedMarkets;
  }
  const res = await fetch(`${PHOENIX_API_BASE}/v1/exchange/snapshot`, {
    headers: { Accept: "application/json" },
  });
  if (!res.ok) {
    throw new Error(`Phoenix snapshot failed (${res.status})`);
  }
  const data = (await res.json()) as {
    markets?: Array<{
      symbol?: string;
      displayName?: string | null;
      assetId?: number;
      marketStatus?: string;
      tickSize?: number;
      baseLotsDecimals?: number;
      leverageTiers?: Array<{ maxLeverage?: number }>;
      metadata?: { assetClass?: string | null } | null;
    }>;
  };
  const map = new Map<string, PhoenixMarketMeta>();
  for (const m of data.markets ?? []) {
    if (!m.symbol) continue;
    const maxLev =
      (m.leverageTiers ?? []).reduce((acc, t) => Math.max(acc, Number(t.maxLeverage ?? 0)), 0) ||
      20;
    map.set(m.symbol.toUpperCase(), {
      symbol: m.symbol,
      displayName: m.displayName ?? undefined,
      assetId: Number(m.assetId ?? 0),
      marketStatus: m.marketStatus ?? "active",
      tickSize: Number(m.tickSize ?? 100),
      baseLotsDecimals: Number(m.baseLotsDecimals ?? 2),
      maxLeverage: Math.max(1, Math.round(maxLev)),
      assetClass: m.metadata?.assetClass ?? "crypto",
    });
  }
  cachedMarkets = map;
  cachedMarketsAt = Date.now();
  return map;
}

export function inferPhoenixPricePrecision(price: number): number {
  if (!Number.isFinite(price) || price <= 0) return 2;
  if (price >= 10_000) return 1;
  if (price >= 100) return 2;
  if (price >= 1) return 3;
  if (price >= 0.01) return 4;
  return 6;
}

export async function fetchPhoenixCandles(
  symbol: string,
  timeframe: ChartTimeframe,
  limit = 160,
  options: { toMs?: number; includePartial?: boolean } = {},
): Promise<PhoenixCandle[]> {
  const tf = toPhoenixTimeframe(timeframe);
  const step = TIMEFRAME_MS[timeframe] ?? 300_000;
  const toMs =
    typeof options.toMs === "number" && Number.isFinite(options.toMs) && options.toMs > 0
      ? Math.floor(options.toMs)
      : Date.now();
  const fromMs = Math.max(0, toMs - step * limit);
  const includePartial = options.includePartial ?? options.toMs === undefined;
  const cleanSymbol = normalizeBaseSymbol(symbol) || symbol.trim().toUpperCase();

  const url = new URL(`${PHOENIX_API_BASE}/v1/candles_v2/${encodeURIComponent(cleanSymbol)}`);
  url.searchParams.set("timeframe", tf);
  url.searchParams.set("from", String(fromMs));
  url.searchParams.set("to", String(toMs));
  url.searchParams.set("limit", String(limit));
  url.searchParams.set("includePartial", includePartial ? "true" : "false");

  const res = await fetch(url.toString(), { headers: { Accept: "application/json" } });
  if (!res.ok) {
    throw new Error(`Phoenix candles failed (${res.status})`);
  }
  const data = (await res.json()) as {
    bars?: Array<{
      time: number;
      open: number;
      high: number;
      low: number;
      close: number;
      volume?: number | null;
    }>;
  };
  const deduped = new Map<number, PhoenixCandle>();
  for (const b of data.bars ?? []) {
    const openTimeMs = b.time < 1_000_000_000_000 ? b.time * 1000 : b.time;
    const close = Number(b.close);
    if (!Number.isFinite(openTimeMs) || !Number.isFinite(close) || close <= 0) continue;
    deduped.set(openTimeMs, {
      openTimeMs,
      open: Number(b.open),
      high: Number(b.high),
      low: Number(b.low),
      close,
      volume: Number(b.volume ?? 0),
    });
  }
  return Array.from(deduped.values()).sort((a, b) => a.openTimeMs - b.openTimeMs);
}

interface RawPhoenixTokenAmount {
  value?: number;
  ui?: string;
}

function tokenAmountToNumber(amt?: RawPhoenixTokenAmount): number {
  if (!amt) return 0;
  const fromUi = amt.ui !== undefined ? Number(amt.ui) : NaN;
  if (Number.isFinite(fromUi)) return fromUi;
  return Number.isFinite(amt.value) ? Number(amt.value) : 0;
}

export interface RawPhoenixSubaccountSnapshot {
  subaccountIndex?: number;
  collateralBalance?: RawPhoenixTokenAmount;
  margin?: {
    collateralBalance?: RawPhoenixTokenAmount;
    effectiveCollateral?: RawPhoenixTokenAmount;
    initialMargin?: RawPhoenixTokenAmount;
    withdrawableQuoteCollateral?: RawPhoenixTokenAmount;
    positions?: Record<
      string,
      {
        positionValue?: RawPhoenixTokenAmount;
        positionInitialMargin?: RawPhoenixTokenAmount;
        liquidationPrice?: RawPhoenixTokenAmount;
      }
    >;
  } | null;
  positions?: Array<{
    symbol?: string;
    basePositionLots?: string | number;
    basePositionUnits?: string | null;
    entryPriceTicks?: string | number;
    entryPriceUsd?: string | null;
  }>;
}

export interface PhoenixCollateralSummary {
  freeCollateralUsd: number | null;
  effectiveCollateralUsd: number | null;
}

export function extractPhoenixFreeCollateral(
  subaccounts: RawPhoenixSubaccountSnapshot[],
): PhoenixCollateralSummary {
  const primary = subaccounts.find((s) => (s.subaccountIndex ?? 0) === 0) ?? subaccounts[0];
  if (!primary) {
    return { freeCollateralUsd: null, effectiveCollateralUsd: null };
  }
  const margin = primary.margin;
  const effective = margin?.effectiveCollateral
    ? tokenAmountToNumber(margin.effectiveCollateral)
    : margin?.collateralBalance
      ? tokenAmountToNumber(margin.collateralBalance)
      : primary.collateralBalance
        ? tokenAmountToNumber(primary.collateralBalance)
        : NaN;
  const initialMargin = margin?.initialMargin ? tokenAmountToNumber(margin.initialMargin) : 0;
  if (!Number.isFinite(effective)) {
    return { freeCollateralUsd: null, effectiveCollateralUsd: null };
  }
  const free = Math.max(0, effective - (Number.isFinite(initialMargin) ? initialMargin : 0));
  return {
    freeCollateralUsd: Number(free.toFixed(2)),
    effectiveCollateralUsd: Number(effective.toFixed(2)),
  };
}

export async function fetchPhoenixTraderCollateral(
  authority: string,
): Promise<PhoenixCollateralSummary> {
  const cleanAuth = authority.trim();
  if (!cleanAuth || !isValidSolanaAddress(cleanAuth)) {
    return { freeCollateralUsd: null, effectiveCollateralUsd: null };
  }
  const url = new URL(`${PHOENIX_API_BASE}/v1/trader/state/${encodeURIComponent(cleanAuth)}`);
  url.searchParams.set("traderPdaIndex", "0");

  const res = await fetch(url.toString(), { headers: { Accept: "application/json" } });
  if (res.status === 404) {
    // Wallet has never initialized/funded a Phoenix trader account -> unequivocally $0 free margin
    return { freeCollateralUsd: 0, effectiveCollateralUsd: 0 };
  }
  if (!res.ok) {
    return { freeCollateralUsd: null, effectiveCollateralUsd: null };
  }
  const data = (await res.json()) as {
    snapshot?: { subaccounts?: RawPhoenixSubaccountSnapshot[] };
  };
  const subaccounts = data.snapshot?.subaccounts ?? [];
  if (subaccounts.length === 0) {
    return { freeCollateralUsd: 0, effectiveCollateralUsd: 0 };
  }
  return extractPhoenixFreeCollateral(subaccounts);
}

export function mapPhoenixSubaccountsToPositions(
  subaccounts: RawPhoenixSubaccountSnapshot[],
  markets: Map<string, PhoenixMarketMeta>,
  markPrices: Record<string, number>,
): Map<string, PhoenixPositionInfo> {
  const result = new Map<string, PhoenixPositionInfo>();
  for (const sub of subaccounts) {
    for (const pos of sub.positions ?? []) {
      const symbol = pos.symbol?.trim().toUpperCase();
      if (!symbol) continue;
      const lots = Number(pos.basePositionLots ?? 0);
      if (!Number.isFinite(lots) || lots === 0) continue;

      const meta = markets.get(symbol);
      const baseDecimals = meta?.baseLotsDecimals ?? 2;
      const tickSize = meta?.tickSize ?? 100;
      const rawUnits = pos.basePositionUnits
        ? Number(pos.basePositionUnits)
        : phoenixBaseLotsToUnits(lots, baseDecimals);
      if (!Number.isFinite(rawUnits) || rawUnits === 0) continue;

      const entryUsd =
        pos.entryPriceUsd && Number(pos.entryPriceUsd) > 0
          ? Number(pos.entryPriceUsd)
          : phoenixTicksToUsd(Number(pos.entryPriceTicks ?? 0), tickSize, baseDecimals);
      if (!Number.isFinite(entryUsd) || entryUsd <= 0) continue;

      const marginInfo = sub.margin?.positions?.[pos.symbol ?? symbol];
      const posVal = Math.abs(tokenAmountToNumber(marginInfo?.positionValue));
      const posIm = tokenAmountToNumber(marginInfo?.positionInitialMargin);
      const maxLev = meta?.maxLeverage ?? 20;
      const leverage =
        posVal > 0 && posIm > 0 ? Math.max(1, Math.min(maxLev, Math.round(posVal / posIm))) : 1;
      const liq = tokenAmountToNumber(marginInfo?.liquidationPrice);
      const isLong = lots > 0;
      const mark = markPrices[symbol] ?? 0;
      const roePercent = computePositionRoePercent(
        { isLong, entryPrice: entryUsd, leverage },
        mark,
      );

      result.set(symbol, {
        symbol,
        isLong,
        entryPrice: entryUsd,
        sizeUnits: Math.abs(rawUnits),
        sizeLabel: `${Math.abs(rawUnits).toFixed(Math.min(4, baseDecimals))} ${symbol}`,
        leverage,
        roePercent,
        liquidationPrice: liq > 0 ? liq : null,
      });
    }
  }
  return result;
}

export async function fetchPhoenixTraderPositions(
  authority: string,
  markets: Map<string, PhoenixMarketMeta>,
  markPrices: Record<string, number>,
): Promise<Map<string, PhoenixPositionInfo>> {
  const cleanAuth = authority.trim();
  if (!cleanAuth) return new Map();
  const url = new URL(`${PHOENIX_API_BASE}/v1/trader/state/${encodeURIComponent(cleanAuth)}`);
  url.searchParams.set("traderPdaIndex", "0");

  const res = await fetch(url.toString(), { headers: { Accept: "application/json" } });
  if (res.status === 404) return new Map();
  if (!res.ok) {
    throw new Error(`Phoenix trader state failed (${res.status})`);
  }
  const data = (await res.json()) as {
    snapshot?: { subaccounts?: RawPhoenixSubaccountSnapshot[] };
  };
  return mapPhoenixSubaccountsToPositions(data.snapshot?.subaccounts ?? [], markets, markPrices);
}

export function toSyncedRoomPosition(
  pos: PhoenixPositionInfo,
  participantId: string,
  avatarSeed: number,
  hideSize: boolean,
): Omit<SyncedRoomPosition, "isSelf"> {
  return {
    id: `self:${pos.symbol}`,
    participantId,
    avatarSeed,
    isLong: pos.isLong,
    entryPrice: pos.entryPrice,
    leverage: pos.leverage,
    ...(hideSize ? {} : { sizeLabel: pos.sizeLabel }),
    ...(pos.roePercent !== null ? { roePercent: Math.round(pos.roePercent * 100) / 100 } : {}),
  };
}

/**
 * Compares previous vs next open Phoenix position for the active room symbol to emit verified
 * on-chain open/close trade callouts automatically when a trader executes natively on phoenix.trade.
 */
export function detectPhoenixTradeCallout(
  prev: PhoenixPositionInfo | undefined,
  next: PhoenixPositionInfo | undefined,
  markPrice: number,
): PhoenixTradeDeltaEvent | null {
  if (!prev && next) {
    return {
      action: "opened",
      symbol: next.symbol,
      isLong: next.isLong,
      price: next.entryPrice,
      leverage: next.leverage,
    };
  }
  if (prev && !next) {
    const closePrice = markPrice > 0 ? markPrice : prev.entryPrice;
    const pnl = computePositionRoePercent(prev, closePrice) ?? undefined;
    return {
      action: "closed",
      symbol: prev.symbol,
      isLong: prev.isLong,
      price: closePrice,
      leverage: prev.leverage,
      ...(pnl !== undefined ? { pnlPercent: Math.round(pnl * 100) / 100 } : {}),
    };
  }
  if (prev && next && prev.isLong !== next.isLong) {
    return {
      action: "opened",
      symbol: next.symbol,
      isLong: next.isLong,
      price: next.entryPrice,
      leverage: next.leverage,
    };
  }
  return null;
}

export function isValidSolanaAddress(raw: string): boolean {
  return /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(raw.trim());
}
