import { useEffect, useState } from "react";
import { CALOVAN_ASSET_ICON_HOSTS, CALOVAN_ASSET_WORKER_URL } from "./endpoints";
import { normalizeBaseSymbol } from "./roomReducer";

export const DEFAULT_EDGE_WORKER_URL = CALOVAN_ASSET_WORKER_URL;
export const ASSET_MANIFEST_PATH = "/v1/assets/manifest.json";
export const ASSET_CATALOG_STORAGE_KEY = "calovan_asset_catalog_v1";
export const ASSET_CATALOG_TTL_MS = 6 * 60 * 60 * 1_000;
export const MAX_ASSET_ICON_BYTES = 1024 * 1024;

export const TRUSTED_ASSET_ICON_HOSTS = new Set<string>(CALOVAN_ASSET_ICON_HOSTS);

export interface AssetCatalogEntry {
  symbol: string;
  name: string;
  kind: string;
  iconUrl: string | null;
  sha256: string | null;
  source?: "curated" | "coingecko";
}

export interface CachedAssetCatalog {
  revision: string;
  etag?: string | null;
  fetchedAtMs: number;
  assets: Record<string, AssetCatalogEntry>;
}

const SYMBOL_ACCENT_COLORS: Readonly<Record<string, string>> = {
  SOL: "#9945FF",
  BTC: "#F7931A",
  ETH: "#627EEA",
  HYPE: "#50E3C2",
  DOGE: "#C2A633",
  BNB: "#F3BA2F",
  AVAX: "#E84142",
  XRP: "#3A9BF7",
  LTC: "#A6A9AA",
  SUI: "#4DA2FF",
  APT: "#2DD8A3",
  JUP: "#C4F564",
  BONK: "#F9A825",
  WIF: "#D99B66",
  PEPE: "#4CAF50",
  ARB: "#28A0F0",
  OP: "#FF0420",
  LINK: "#2A5ADA",
  UNI: "#FF007A",
  AAVE: "#B6509E",
  MSTR: "#E53935",
  NVDA: "#76B900",
  TSLA: "#E31937",
  SPCX: "#64D9E7",
  USDC: "#2775CA",
  USDT: "#26A17B",
};

function hasUnsafePath(value: string): boolean {
  const lower = value.toLowerCase();
  if (lower.includes("%2e") || lower.includes("%2f") || lower.includes("%5c")) return true;
  const pathOnly = value.split("?")[0]?.split("#")[0] ?? value;
  return pathOnly.split("/").some((segment) => segment === "." || segment === "..");
}

function normalizeSha256(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const cleaned = raw.trim().toLowerCase();
  return /^[a-f0-9]{64}$/.test(cleaned) ? cleaned : null;
}

/**
 * Validates and resolves an icon path from `flare-edge-worker`'s `/v1/assets/manifest.json`
 * (mirroring Calovan Mobile's `AssetCatalogRepository.kt` URL hygiene checks).
 */
export function resolveAssetIconUrl(
  rawIcon: string | null | undefined,
  baseOrigin: string = DEFAULT_EDGE_WORKER_URL,
): string | null {
  const raw = rawIcon?.trim();
  if (!raw) return null;
  if (/[\s\u0000-\u001F\u007F\\@]/.test(raw)) return null;
  if (raw.startsWith("//")) return null;

  const cleanOrigin = baseOrigin.trim().replace(/\/+$/, "") || DEFAULT_EDGE_WORKER_URL;
  const schemeIdx = raw.indexOf(":");
  const slashIdx = raw.indexOf("/");
  const queryIdx = raw.indexOf("?");
  const hashIdx = raw.indexOf("#");
  const boundaries = [slashIdx, queryIdx, hashIdx].filter((idx) => idx >= 0);
  const firstBoundary = boundaries.length > 0 ? Math.min(...boundaries) : raw.length;
  const hasScheme = schemeIdx > 0 && schemeIdx < firstBoundary;

  try {
    if (hasScheme) {
      if (hasUnsafePath(raw)) return null;
      const parsed = new URL(raw);
      if (parsed.protocol !== "https:" || !parsed.hostname) return null;
      if (parsed.username || parsed.password) return null;
      if (hasUnsafePath(parsed.pathname)) return null;
      return parsed.toString();
    }

    if (hasUnsafePath(raw)) return null;
    const candidate = `${cleanOrigin}/${raw.replace(/^\/+/, "")}`;
    const parsed = new URL(candidate);
    const originParsed = new URL(cleanOrigin);
    if (
      parsed.protocol !== "https:" ||
      parsed.hostname.toLowerCase() !== originParsed.hostname.toLowerCase() ||
      parsed.username ||
      parsed.password ||
      hasUnsafePath(parsed.pathname)
    ) {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

export function isTrustedAssetIconUrl(urlStr: string): boolean {
  const raw = urlStr.trim();
  if (!raw || hasUnsafePath(raw)) return false;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "https:") return false;
    if (parsed.username || parsed.password) return false;
    const host = parsed.hostname.toLowerCase();
    if (!TRUSTED_ASSET_ICON_HOSTS.has(host)) return false;
    if (hasUnsafePath(parsed.pathname)) return false;
    const isIconPath =
      parsed.pathname.startsWith("/v1/assets/icons/") ||
      parsed.pathname.startsWith("/api/assets/v1/icons/") ||
      parsed.pathname.startsWith("/assets/");
    return isIconPath;
  } catch {
    return false;
  }
}

/**
 * Parses `flare-edge-worker`'s `GET /v1/assets/manifest.json` (`schemaVersion: 1`) payload into a
 * normalized uppercase-symbol lookup map.
 */
export function parseAssetManifest(
  raw: unknown,
  baseOrigin: string = DEFAULT_EDGE_WORKER_URL,
): { revision: string; assets: Record<string, AssetCatalogEntry> } | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  if (obj.schemaVersion !== 1 || !Array.isArray(obj.assets)) return null;
  const revision = typeof obj.revision === "string" && obj.revision.trim() ? obj.revision.trim() : "v1";

  const assets: Record<string, AssetCatalogEntry> = {};
  for (const item of obj.assets) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const symbolRaw = typeof rec.symbol === "string" ? rec.symbol.trim() : "";
    if (!symbolRaw) continue;
    const key = symbolRaw.toUpperCase();
    const name = typeof rec.name === "string" && rec.name.trim() ? rec.name.trim() : symbolRaw;
    const kind = typeof rec.kind === "string" && rec.kind.trim() ? rec.kind.trim().toLowerCase() : "crypto";
    const iconUrl = resolveAssetIconUrl(typeof rec.icon === "string" ? rec.icon : null, baseOrigin);
    const sha256 = iconUrl ? normalizeSha256(rec.sha256) : null;
    const source =
      rec.source === "curated" || rec.source === "coingecko" ? rec.source : undefined;

    assets[key] = {
      symbol: symbolRaw,
      name,
      kind,
      iconUrl,
      sha256,
      ...(source ? { source } : {}),
    };
  }

  return { revision, assets };
}

/**
 * Resolves a venue market ticker (e.g. `SOL-PERP`, `1000BONK`, `kPEPE`, `EQNVDA`, `SOL/USD`) to its
 * catalog metadata entry from `flare-edge-worker`.
 */
export function lookupAssetMetadata(
  assets: Record<string, AssetCatalogEntry> | null | undefined,
  rawSymbol: string,
): AssetCatalogEntry | null {
  if (!assets || !rawSymbol) return null;
  const exact = rawSymbol.trim().toUpperCase();
  if (!exact) return null;

  if (assets[exact]) return assets[exact];

  const base = normalizeBaseSymbol(exact);
  if (base && assets[base]) return assets[base];

  const candidates: string[] = [];
  if (base.startsWith("1000") && base.length > 4) {
    candidates.push(base.slice(4));
  }
  if (base.startsWith("K") && base.length >= 4) {
    candidates.push(base.slice(1));
  }
  if (base.startsWith("EQ") && base.length >= 4) {
    candidates.push(base.slice(2));
  }
  if (base.endsWith("X") && base.length >= 4) {
    candidates.push(base.slice(0, -1));
  }

  for (const candidate of candidates) {
    if (assets[candidate]) return assets[candidate];
  }

  return null;
}

export function getAssetFallbackColor(rawSymbol: string): string {
  const base = normalizeBaseSymbol(rawSymbol) || rawSymbol.trim().toUpperCase();
  if (base && SYMBOL_ACCENT_COLORS[base]) {
    return SYMBOL_ACCENT_COLORS[base];
  }
  let hash = 0;
  for (let i = 0; i < base.length; i++) {
    hash = (Math.imul(31, hash) + base.charCodeAt(i)) | 0;
  }
  const hue = Math.abs(hash) % 360;
  return `hsl(${hue}, 68%, 58%)`;
}

// --- Shared client-side reactive cache across popup, sidepanel, PiP & Phoenix overlay ---

let memoryCatalog: CachedAssetCatalog | null = null;
let hydrateStarted = false;
let refreshInFlight = false;
let catalogSettled = false;
const listeners = new Set<() => void>();

function notifyCatalogListeners(): void {
  for (const listener of listeners) {
    try {
      listener();
    } catch {}
  }
}

function setMemoryCatalog(next: CachedAssetCatalog | null): void {
  if (!next) return;
  const becameSettled = !catalogSettled && Object.keys(next.assets).length > 0;
  if (becameSettled) {
    catalogSettled = true;
  }
  if (
    memoryCatalog &&
    memoryCatalog.revision === next.revision &&
    memoryCatalog.fetchedAtMs === next.fetchedAtMs
  ) {
    if (becameSettled) notifyCatalogListeners();
    return;
  }
  memoryCatalog = next;
  notifyCatalogListeners();
}

export function hasUntrustedAssetIcon(catalog: CachedAssetCatalog | null | undefined): boolean {
  if (!catalog?.assets) return false;
  for (const entry of Object.values(catalog.assets)) {
    if (entry?.iconUrl && !isTrustedAssetIconUrl(entry.iconUrl)) {
      return true;
    }
  }
  return false;
}

export function isCatalogStale(
  catalog: CachedAssetCatalog | null,
  nowMs: number = Date.now(),
): boolean {
  if (!catalog) return true;
  if (Object.keys(catalog.assets).length === 0) return true;
  if (hasUntrustedAssetIcon(catalog)) return true;
  return nowMs - catalog.fetchedAtMs > ASSET_CATALOG_TTL_MS;
}

function requestCatalogRefresh(): void {
  if (refreshInFlight) return;
  refreshInFlight = true;

  const finish = (catalog?: CachedAssetCatalog | null) => {
    refreshInFlight = false;
    catalogSettled = true;
    if (catalog) {
      setMemoryCatalog(catalog);
    } else {
      notifyCatalogListeners();
    }
  };

  if (typeof chrome !== "undefined" && chrome.runtime?.sendMessage) {
    try {
      chrome.runtime.sendMessage({ type: "FETCH_ASSET_CATALOG" }, (res) => {
        if (chrome.runtime.lastError) {
          finish(null);
          return;
        }
        const typed = res as { ok?: boolean; assetCatalog?: CachedAssetCatalog } | undefined;
        finish(typed?.ok && typed.assetCatalog ? typed.assetCatalog : null);
      });
      return;
    } catch {
      // Fall through to direct edge fetch
    }
  }

  void fetch(`${DEFAULT_EDGE_WORKER_URL}${ASSET_MANIFEST_PATH}`, {
    method: "GET",
    headers: { accept: "application/json" },
  })
    .then((r) => (r.ok ? r.json() : null))
    .then((json) => {
      const parsed = parseAssetManifest(json, DEFAULT_EDGE_WORKER_URL);
      if (parsed) {
        finish({
          revision: parsed.revision,
          fetchedAtMs: Date.now(),
          assets: parsed.assets,
        });
      } else {
        finish(null);
      }
    })
    .catch(() => finish(null));
}

function ensureCatalogHydrated(): void {
  if (hydrateStarted) {
    if (isCatalogStale(memoryCatalog)) {
      requestCatalogRefresh();
    }
    return;
  }
  hydrateStarted = true;

  if (typeof chrome !== "undefined" && chrome.storage?.onChanged) {
    try {
      chrome.storage.onChanged.addListener((changes, areaName) => {
        if (areaName !== "local") return;
        const change = changes[ASSET_CATALOG_STORAGE_KEY];
        if (change?.newValue && typeof change.newValue === "object") {
          setMemoryCatalog(change.newValue as CachedAssetCatalog);
        }
      });
    } catch {}
  }

  if (typeof chrome !== "undefined" && chrome.storage?.local?.get) {
    try {
      chrome.storage.local.get(ASSET_CATALOG_STORAGE_KEY, (items) => {
        const stored = items?.[ASSET_CATALOG_STORAGE_KEY] as CachedAssetCatalog | undefined;
        if (stored && typeof stored === "object" && stored.assets) {
          setMemoryCatalog(stored);
        }
        if (isCatalogStale(stored ?? memoryCatalog)) {
          requestCatalogRefresh();
        }
      });
      return;
    } catch {}
  }

  requestCatalogRefresh();
}

export function useAssetCatalogState(): {
  assets: Record<string, AssetCatalogEntry>;
  loading: boolean;
} {
  const [state, setState] = useState<{
    assets: Record<string, AssetCatalogEntry>;
    loading: boolean;
  }>(() => ({
    assets: memoryCatalog?.assets ?? {},
    loading: !catalogSettled && !memoryCatalog,
  }));

  useEffect(() => {
    const onUpdate = () => {
      setState({
        assets: memoryCatalog?.assets ?? {},
        loading: !catalogSettled && !memoryCatalog,
      });
    };
    listeners.add(onUpdate);
    ensureCatalogHydrated();
    onUpdate();
    return () => {
      listeners.delete(onUpdate);
    };
  }, []);

  return state;
}

export function useAssetCatalog(): Record<string, AssetCatalogEntry> {
  return useAssetCatalogState().assets;
}
