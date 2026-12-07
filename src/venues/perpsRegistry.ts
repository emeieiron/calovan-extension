export type PerpVenueId = "phoenix";

export interface PerpVenueDefinition {
  id: PerpVenueId;
  shortLabel: string;
  fullLabel: string;
  proLabel: string;
  enabled: boolean;
}

export const DEFAULT_PERP_VENUE_ID: PerpVenueId = "phoenix";

/**
 * Extensible perpetuals venue registry for the Perps tab.
 * Defaults to Phoenix; additional perp venues plug in here cleanly.
 */
export const PERP_VENUES: readonly PerpVenueDefinition[] = [
  {
    id: "phoenix",
    shortLabel: "Phoenix",
    fullLabel: "Phoenix Perps",
    proLabel: "Phoenix Pro",
    enabled: true,
  },
];

export function getPerpVenue(id: PerpVenueId): PerpVenueDefinition {
  return PERP_VENUES.find((v) => v.id === id) ?? PERP_VENUES[0];
}
