import type { OrderPrefillRequest, OrderPrefillResult } from "../shared/extensionMessages";

export interface SiteMarketContext {
  venueId: string;
  venueDisplayName: string;
  marketId: string;
  marketSymbol: string;
  url: string;
}

export interface SiteVenueAdapter {
  readonly venueId: string;
  readonly displayName: string;
  matchesUrl(url: string): boolean;
  parseMarketFromUrl(url: string): SiteMarketContext | null;
  buildMarketUrl(marketSymbol: string, roomCode?: string): string;
  findChartAnchorElement(): HTMLElement | null;
  prefillOrderForm(request: OrderPrefillRequest): Promise<OrderPrefillResult>;
}
