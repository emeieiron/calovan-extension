/**
 * Centralized Calovan backend, Phoenix Perps, Jupiter, and Solana mainnet endpoints.
 */

export const CALOVAN_ROOM_BASE_URL = "https://live.mcxross.xyz";
export const CALOVAN_SIGNER_ORIGIN = CALOVAN_ROOM_BASE_URL;
export const CALOVAN_JUPITER_WORKER_URL = "https://jupiter.mcxross.xyz";
export const JUPITER_PREDICTION_API_BASE = `${CALOVAN_JUPITER_WORKER_URL}/prediction/v1`;
export const CALOVAN_ASSET_WORKER_URL = "https://markets.mcxross.xyz";
export const CALOVAN_ASSET_ICON_HOSTS = ["markets.mcxross.xyz", "flare.mcxross.xyz"] as const;
export const CALOVAN_PASSKEY_RP_ID = "live.mcxross.xyz";

export const PHOENIX_API_BASE = "https://perp-api.phoenix.trade";
export const PHOENIX_WS_URL = "wss://perp-api.phoenix.trade/v1/ws";
export const PHOENIX_URL_PATTERNS: string[] = [
  "https://www.phoenix.trade/*",
  "https://phoenix.trade/*",
];

export const SOLANA_USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
