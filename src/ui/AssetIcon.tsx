import React, { useEffect, useState } from "react";
import { getAssetFallbackColor, useAssetMetadata } from "../shared/assetCatalog";
import { normalizeBaseSymbol } from "../shared/roomReducer";

const dataUrlCache = new Map<string, string>();
const failedDataUrlAttempts = new Set<string>();

interface AssetIconProps {
  symbol: string;
  size?: number;
  framed?: boolean;
  style?: React.CSSProperties;
}

/**
 * Renders an asset icon powered by Calovan's `flare-edge-worker` asset catalog
 * (`https://markets.mcxross.xyz/v1/assets/manifest.json`), with automatic CSP data-URL fallback
 * when embedded inside third-party pages and a clean monogram badge if an icon isn't available.
 *
 * - Curated SVGs (e.g. `sol.svg` 101×88, `hype.svg`, `btc.svg`) render with `object-fit: contain`
 *   and no circular crop so freeform vector marks are never clipped at the corners.
 * - When `framed` is set (e.g. on bright primary CTA buttons), icons get an inset dark circular
 *   chip with breathing padding so light/mint logos keep crisp contrast without clipping.
 * - Raster CoinGecko icons (`.jpg`/`.png`/`.webp`) clip cleanly into a round coin badge.
 */
export const AssetIcon: React.FC<AssetIconProps> = ({
  symbol,
  size = 16,
  framed = false,
  style,
}) => {
  const metadata = useAssetMetadata(symbol);
  const remoteUrl = metadata?.iconUrl ?? null;

  const [imgSrc, setImgSrc] = useState<string | null>(() =>
    remoteUrl ? (dataUrlCache.get(remoteUrl) ?? remoteUrl) : null,
  );
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    setImgFailed(false);
    if (!remoteUrl) {
      setImgSrc(null);
      return;
    }
    setImgSrc(dataUrlCache.get(remoteUrl) ?? remoteUrl);
  }, [remoteUrl, symbol]);

  const handleImgError = () => {
    if (
      remoteUrl &&
      imgSrc === remoteUrl &&
      !failedDataUrlAttempts.has(remoteUrl) &&
      typeof window !== "undefined" &&
      window.location.protocol !== "chrome-extension:" &&
      typeof chrome !== "undefined" &&
      chrome.runtime?.sendMessage
    ) {
      failedDataUrlAttempts.add(remoteUrl);
      try {
        chrome.runtime.sendMessage(
          { type: "FETCH_ASSET_ICON_DATA_URL", url: remoteUrl },
          (res) => {
            if (chrome.runtime.lastError) {
              setImgFailed(true);
              return;
            }
            const typed = res as { ok?: boolean; iconDataUrl?: string | null } | undefined;
            if (typed?.ok && typed.iconDataUrl) {
              dataUrlCache.set(remoteUrl, typed.iconDataUrl);
              setImgSrc(typed.iconDataUrl);
            } else {
              setImgFailed(true);
            }
          },
        );
        return;
      } catch {
        // Fall back to monogram badge
      }
    }
    setImgFailed(true);
  };

  const base = normalizeBaseSymbol(symbol) || symbol.trim().toUpperCase() || "?";
  const accent = getAssetFallbackColor(base);
  const showImage = Boolean(imgSrc) && !imgFailed;
  const isSvg =
    showImage &&
    ((remoteUrl?.toLowerCase().split("?")[0]?.endsWith(".svg") ?? false) ||
      (imgSrc?.startsWith("data:image/svg+xml") ?? false));

  const useCircularFrame = !showImage || framed || !isSvg;
  const insetPadding = showImage && isSvg && framed ? Math.max(2, Math.round(size * 0.17)) : 0;

  return (
    <span
      aria-hidden="true"
      title={metadata?.name || base}
      style={{
        width: size,
        height: size,
        borderRadius: useCircularFrame ? 999 : 0,
        overflow: useCircularFrame ? "hidden" : "visible",
        padding: insetPadding,
        boxSizing: "border-box",
        flexShrink: 0,
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        background: !showImage
          ? accent
          : framed
            ? "#0A0A0A"
            : isSvg
              ? "transparent"
              : "#141414",
        color: "#0A0A0A",
        fontSize: Math.max(8, Math.round(size * 0.54)),
        fontWeight: 800,
        lineHeight: 1,
        boxShadow:
          !showImage || framed || !isSvg ? "inset 0 0 0 1px rgba(255, 255, 255, 0.1)" : "none",
        verticalAlign: "middle",
        ...style,
      }}
    >
      {showImage ? (
        <img
          src={imgSrc!}
          alt=""
          draggable={false}
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          onError={handleImgError}
          style={{
            width: "100%",
            height: "100%",
            objectFit: isSvg ? "contain" : "cover",
            display: "block",
          }}
        />
      ) : (
        base.slice(0, 1)
      )}
    </span>
  );
};
