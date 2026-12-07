import { normalizeBaseSymbol } from "../../shared/roomReducer";
import type { ChartTimeframe, PhoenixCandle } from "../../shared/roomTypes";
import {
  fetchPhoenixCandles,
  fetchPhoenixMarkets,
  PHOENIX_WS_URL,
  toPhoenixTimeframe,
  type PhoenixMarketMeta,
} from "./phoenixApi";

export interface PhoenixMarketStats {
  symbol: string;
  markPrice: number;
  oraclePrice: number;
  prevDayMarkPrice: number;
  change24hPercent: number | null;
  dayVolumeUsd: number;
  openInterest: number;
  fundingRate1hPercent: number | null;
  timestamp: number;
}

export interface PhoenixBookLevel {
  price: number;
  size: number;
}

export interface PhoenixOrderBook {
  symbol: string;
  bids: PhoenixBookLevel[];
  asks: PhoenixBookLevel[];
  bestBid: number | null;
  bestAsk: number | null;
  midPrice: number | null;
  spreadBps: number | null;
  timestamp: number;
}

export interface PhoenixStreamSnapshot {
  symbol: string;
  timeframe: ChartTimeframe;
  connected: boolean;
  loadingCandles: boolean;
  markets: PhoenixMarketMeta[];
  stats: PhoenixMarketStats | null;
  book: PhoenixOrderBook | null;
  candles: PhoenixCandle[];
  error: string | null;
}

export function parsePhoenixMarketStats(
  raw: Record<string, unknown>,
  fallbackSymbol: string,
): PhoenixMarketStats | null {
  const symbol = normalizeBaseSymbol(String(raw.symbol ?? fallbackSymbol)) || fallbackSymbol;
  const markPrice = Number(raw.markPrice ?? 0);
  if (!Number.isFinite(markPrice) || markPrice <= 0) return null;

  const oraclePrice = Number(raw.oraclePrice ?? markPrice);
  const prevDayMarkPrice = Number(raw.prevDayMarkPrice ?? 0);
  const change24hPercent =
    Number.isFinite(prevDayMarkPrice) && prevDayMarkPrice > 0
      ? ((markPrice - prevDayMarkPrice) / prevDayMarkPrice) * 100
      : null;

  const dayVolumeUsd = Number(raw.dayVolumeUsd ?? 0);
  const openInterest = Number(raw.openInterest ?? 0);
  const rawFunding = raw.currentFundingRate;
  const fundingRate1hPercent =
    rawFunding !== undefined && rawFunding !== null && Number.isFinite(Number(rawFunding))
      ? Number(rawFunding)
      : null;

  return {
    symbol,
    markPrice,
    oraclePrice: Number.isFinite(oraclePrice) && oraclePrice > 0 ? oraclePrice : markPrice,
    prevDayMarkPrice: Number.isFinite(prevDayMarkPrice) ? prevDayMarkPrice : 0,
    change24hPercent,
    dayVolumeUsd: Number.isFinite(dayVolumeUsd) ? dayVolumeUsd : 0,
    openInterest: Number.isFinite(openInterest) ? openInterest : 0,
    fundingRate1hPercent,
    timestamp: Number(raw.timestamp ?? Math.floor(Date.now() / 1000)),
  };
}

function parseLevels(rawLevels: unknown, limit = 10): PhoenixBookLevel[] {
  if (!Array.isArray(rawLevels)) return [];
  const out: PhoenixBookLevel[] = [];
  for (const row of rawLevels) {
    if (out.length >= limit) break;
    if (!Array.isArray(row) || row.length < 2) continue;
    const price = Number(row[0]);
    const size = Number(row[1]);
    if (Number.isFinite(price) && price > 0 && Number.isFinite(size) && size >= 0) {
      out.push({ price, size });
    }
  }
  return out;
}

export function parsePhoenixL2Book(
  raw: Record<string, unknown>,
  fallbackSymbol: string,
): PhoenixOrderBook | null {
  const symbol = normalizeBaseSymbol(String(raw.coin ?? raw.symbol ?? fallbackSymbol)) || fallbackSymbol;
  const bids = parseLevels(raw.bids, 10);
  const asks = parseLevels(raw.asks, 10);
  if (bids.length === 0 && asks.length === 0) return null;

  const bestBid = bids[0]?.price ?? null;
  const bestAsk = asks[0]?.price ?? null;
  const midPrice =
    bestBid !== null && bestAsk !== null
      ? (bestBid + bestAsk) / 2
      : bestBid ?? bestAsk;
  const spreadBps =
    bestBid !== null && bestAsk !== null && midPrice && midPrice > 0
      ? ((bestAsk - bestBid) / midPrice) * 10_000
      : null;

  return {
    symbol,
    bids,
    asks,
    bestBid,
    bestAsk,
    midPrice,
    spreadBps,
    timestamp: Number(raw.timestamp ?? Math.floor(Date.now() / 1000)),
  };
}

export function mergePhoenixCandle(
  existing: PhoenixCandle[],
  incoming: PhoenixCandle,
  maxBars = 120,
): PhoenixCandle[] {
  if (!Number.isFinite(incoming.close) || incoming.close <= 0) return existing;
  if (existing.length === 0) return [incoming];
  const last = existing[existing.length - 1];
  if (incoming.openTimeMs === last.openTimeMs) {
    const next = existing.slice();
    next[next.length - 1] = incoming;
    return next;
  }
  if (incoming.openTimeMs > last.openTimeMs) {
    const next = [...existing, incoming];
    return next.length > maxBars ? next.slice(next.length - maxBars) : next;
  }
  const idx = existing.findIndex((c) => c.openTimeMs === incoming.openTimeMs);
  if (idx >= 0) {
    const next = existing.slice();
    next[idx] = incoming;
    return next;
  }
  return existing;
}

/**
 * Direct Phoenix Perps REST + WebSocket stream client powering the custom always-on-top PiP terminal.
 * Subscribes to marketStats, l2Book, and candles for the active market with automatic reconnect.
 */
export class PhoenixMarketStreamClient {
  private ws: WebSocket | null = null;
  private reconnectTimer: number | null = null;
  private disposed = false;
  private subSymbol = "";
  private subTf = "";
  private loadToken = 0;

  private state: PhoenixStreamSnapshot;

  constructor(
    initialSymbol: string,
    initialTimeframe: ChartTimeframe,
    private readonly onUpdate: (snapshot: PhoenixStreamSnapshot) => void,
  ) {
    const sym = normalizeBaseSymbol(initialSymbol) || "SOL";
    this.state = {
      symbol: sym,
      timeframe: initialTimeframe,
      connected: false,
      loadingCandles: true,
      markets: [],
      stats: null,
      book: null,
      candles: [],
      error: null,
    };
  }

  start(): void {
    this.disposed = false;
    void this.loadMarkets();
    void this.loadCandles(this.state.symbol, this.state.timeframe);
    this.connectWs();
  }

  setMarket(symbol: string, timeframe?: ChartTimeframe): void {
    const nextSym = normalizeBaseSymbol(symbol) || "SOL";
    const nextTf = timeframe ?? this.state.timeframe;
    const symChanged = nextSym !== this.state.symbol;
    const tfChanged = nextTf !== this.state.timeframe;
    if (!symChanged && !tfChanged) return;

    this.state = {
      ...this.state,
      symbol: nextSym,
      timeframe: nextTf,
      loadingCandles: true,
      ...(symChanged ? { stats: null, book: null, candles: [] } : {}),
      error: null,
    };
    this.emit();
    this.syncSubscriptions();
    void this.loadCandles(nextSym, nextTf);
  }

  destroy(): void {
    this.disposed = true;
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      const s = this.ws;
      this.ws = null;
      s.onopen = null;
      s.onmessage = null;
      s.onclose = null;
      s.onerror = null;
      try {
        s.close(1000, "PiP closed");
      } catch {}
    }
  }

  private emit(): void {
    if (this.disposed) return;
    this.onUpdate(this.state);
  }

  private async loadMarkets(): Promise<void> {
    try {
      const map = await fetchPhoenixMarkets();
      if (this.disposed) return;
      const featuredOrder = ["SOL", "BTC", "ETH", "HYPE", "DOGE", "AVAX", "BNB", "MSTR", "LTC", "UNI"];
      const list = Array.from(map.values())
        .filter((m) => m.marketStatus === "active")
        .sort((a, b) => {
          const ia = featuredOrder.indexOf(a.symbol.toUpperCase());
          const ib = featuredOrder.indexOf(b.symbol.toUpperCase());
          if (ia !== -1 && ib !== -1) return ia - ib;
          if (ia !== -1) return -1;
          if (ib !== -1) return 1;
          return a.symbol.localeCompare(b.symbol);
        });
      this.state = { ...this.state, markets: list };
      this.emit();
    } catch {
      // Non-fatal; fallback market list still works
    }
  }

  private async loadCandles(symbol: string, timeframe: ChartTimeframe): Promise<void> {
    const token = ++this.loadToken;
    try {
      const candles = await fetchPhoenixCandles(symbol, timeframe, 96);
      if (this.disposed || token !== this.loadToken) return;
      const lastClose = candles.length > 0 ? candles[candles.length - 1].close : 0;
      const statsFallback =
        !this.state.stats && lastClose > 0
          ? {
              symbol,
              markPrice: lastClose,
              oraclePrice: lastClose,
              prevDayMarkPrice: 0,
              change24hPercent: null,
              dayVolumeUsd: 0,
              openInterest: 0,
              fundingRate1hPercent: null,
              timestamp: Math.floor(Date.now() / 1000),
            }
          : this.state.stats;
      this.state = {
        ...this.state,
        candles,
        stats: statsFallback,
        loadingCandles: false,
        error: null,
      };
      this.emit();
    } catch (err) {
      if (this.disposed || token !== this.loadToken) return;
      this.state = {
        ...this.state,
        loadingCandles: false,
        error: err instanceof Error ? err.message : "Could not load Phoenix candles.",
      };
      this.emit();
    }
  }

  private sendWs(type: "subscribe" | "unsubscribe", subscription: Record<string, unknown>): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    try {
      this.ws.send(JSON.stringify({ type, subscription }));
    } catch {}
  }

  private syncSubscriptions(): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    const targetSym = this.state.symbol;
    const targetTf = toPhoenixTimeframe(this.state.timeframe);

    if (this.subSymbol && (this.subSymbol !== targetSym || this.subTf !== targetTf)) {
      this.sendWs("unsubscribe", {
        channel: "candles",
        symbol: this.subSymbol,
        timeframe: this.subTf,
      });
    }
    if (this.subSymbol && this.subSymbol !== targetSym) {
      this.sendWs("unsubscribe", { channel: "marketStats", symbol: this.subSymbol });
      this.sendWs("unsubscribe", { channel: "l2Book", coin: this.subSymbol });
    }

    if (this.subSymbol !== targetSym) {
      this.sendWs("subscribe", { channel: "marketStats", symbol: targetSym });
      this.sendWs("subscribe", { channel: "l2Book", coin: targetSym });
    }
    if (this.subSymbol !== targetSym || this.subTf !== targetTf) {
      this.sendWs("subscribe", {
        channel: "candles",
        symbol: targetSym,
        timeframe: targetTf,
      });
    }

    this.subSymbol = targetSym;
    this.subTf = targetTf;
  }

  private connectWs(): void {
    if (this.disposed) return;
    const ws = new WebSocket(PHOENIX_WS_URL);
    this.ws = ws;
    this.subSymbol = "";
    this.subTf = "";

    ws.onopen = () => {
      if (this.ws !== ws || this.disposed) return;
      this.state = { ...this.state, connected: true, error: null };
      this.emit();
      this.syncSubscriptions();
    };

    ws.onmessage = (event) => {
      if (this.ws !== ws || this.disposed) return;
      let payload: Record<string, unknown>;
      try {
        payload = JSON.parse(String(event.data)) as Record<string, unknown>;
      } catch {
        return;
      }

      const channel = payload.channel;
      if (channel === "marketStats") {
        const stats = parsePhoenixMarketStats(payload, this.state.symbol);
        if (stats && stats.symbol === this.state.symbol) {
          this.state = { ...this.state, stats };
          this.emit();
        }
      } else if (channel === "l2Book") {
        const book = parsePhoenixL2Book(payload, this.state.symbol);
        if (book && book.symbol === this.state.symbol) {
          this.state = { ...this.state, book };
          this.emit();
        }
      } else if (channel === "candle" && payload.candle && typeof payload.candle === "object") {
        const rawSym = normalizeBaseSymbol(String(payload.symbol ?? this.state.symbol));
        if (rawSym && rawSym !== this.state.symbol) return;
        const c = payload.candle as Record<string, unknown>;
        const rawTime = Number(c.time ?? 0);
        const candle: PhoenixCandle = {
          openTimeMs: rawTime < 1_000_000_000_000 ? rawTime * 1000 : rawTime,
          open: Number(c.open ?? 0),
          high: Number(c.high ?? 0),
          low: Number(c.low ?? 0),
          close: Number(c.close ?? 0),
          volume: Number(c.volume ?? 0),
        };
        if (candle.close > 0) {
          const candles = mergePhoenixCandle(this.state.candles, candle);
          this.state = { ...this.state, candles };
          this.emit();
        }
      }
    };

    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.subSymbol = "";
      this.subTf = "";
      if (this.disposed) return;
      this.state = { ...this.state, connected: false };
      this.emit();
      this.reconnectTimer = window.setTimeout(() => {
        this.reconnectTimer = null;
        this.connectWs();
      }, 2_500);
    };

    ws.onerror = () => {
      // Handled by onclose reconnect loop
    };
  }
}
