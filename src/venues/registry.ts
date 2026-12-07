import { phoenixSiteAdapter } from "./phoenix/phoenixAdapter";
import type { SiteVenueAdapter } from "./types";

const REGISTERED_ADAPTERS: SiteVenueAdapter[] = [phoenixSiteAdapter];

export function resolveVenueAdapter(url: string): SiteVenueAdapter | null {
  return REGISTERED_ADAPTERS.find((adapter) => adapter.matchesUrl(url)) ?? null;
}

export function getVenueAdapterById(venueId: string): SiteVenueAdapter | null {
  const clean = venueId.trim().toLowerCase();
  return REGISTERED_ADAPTERS.find((adapter) => adapter.venueId === clean) ?? null;
}

export { phoenixSiteAdapter };
