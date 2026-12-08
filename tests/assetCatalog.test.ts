import { describe, expect, it } from "vitest";
import {
  DEFAULT_EDGE_WORKER_URL,
  getAssetFallbackColor,
  hasUntrustedAssetIcon,
  isCatalogStale,
  isTrustedAssetIconUrl,
  lookupAssetMetadata,
  parseAssetManifest,
  resolveAssetIconUrl,
} from "../src/shared/assetCatalog";

describe("assetCatalog (flare-edge-worker icons)", () => {
  it("resolves safe relative and absolute https icon URLs and rejects unsafe inputs", () => {
    expect(resolveAssetIconUrl("/v1/assets/icons/solana-aabbccddeeff.png")).toBe(
      `${DEFAULT_EDGE_WORKER_URL}/v1/assets/icons/solana-aabbccddeeff.png`,
    );
    expect(resolveAssetIconUrl("v1/assets/icons/bitcoin-112233445566.webp")).toBe(
      `${DEFAULT_EDGE_WORKER_URL}/v1/assets/icons/bitcoin-112233445566.webp`,
    );
    expect(
      resolveAssetIconUrl("https://flare.mcxross.xyz/api/assets/v1/icons/sol.svg"),
    ).toBe("https://flare.mcxross.xyz/api/assets/v1/icons/sol.svg");

    // Unsafe URLs must be rejected
    expect(resolveAssetIconUrl("http://markets.calovan.xyz/v1/assets/icons/sol.png")).toBeNull();
    expect(resolveAssetIconUrl("//evil.example/sol.png")).toBeNull();
    expect(resolveAssetIconUrl("/v1/assets/../secrets")).toBeNull();
    expect(resolveAssetIconUrl("/v1/assets/%2e%2e/secrets")).toBeNull();
    expect(resolveAssetIconUrl("https://user:pass@markets.calovan.xyz/a.png")).toBeNull();
    expect(resolveAssetIconUrl("javascript:alert(1)")).toBeNull();
  });

  it("restricts CSP icon proxy strictly to trusted Calovan asset hosts", () => {
    expect(
      isTrustedAssetIconUrl("https://markets.calovan.xyz/v1/assets/icons/solana-1234567890ab.png"),
    ).toBe(true);
    expect(isTrustedAssetIconUrl("https://flare.mcxross.xyz/api/assets/v1/icons/sol.svg")).toBe(
      true,
    );
    expect(isTrustedAssetIconUrl("https://evil.example/sol.png")).toBe(false);
    expect(isTrustedAssetIconUrl("http://markets.calovan.xyz/v1/assets/icons/sol.png")).toBe(
      false,
    );
    expect(isTrustedAssetIconUrl("https://markets.calovan.xyz/v1/assets/../admin")).toBe(false);
  });

  it("parses flare-edge-worker schemaVersion 1 manifests and resolves venue symbol variants", () => {
    const validSha = "a".repeat(64);
    const parsed = parseAssetManifest({
      schemaVersion: 1,
      revision: "rev-2026-12-07",
      assets: [
        {
          symbol: "SOL",
          name: "Solana",
          kind: "crypto",
          icon: "https://markets.calovan.xyz/v1/assets/icons/solana-aabbccddeeff.png",
          sha256: validSha,
          source: "coingecko",
        },
        {
          symbol: "BONK",
          name: "Bonk",
          kind: "crypto",
          icon: "/v1/assets/icons/bonk-112233445566.webp",
          sha256: "not-a-sha",
          source: "coingecko",
        },
        {
          symbol: "PEPE",
          name: "Pepe",
          kind: "crypto",
          icon: "/v1/assets/icons/pepe-998877665544.png",
          source: "coingecko",
        },
        {
          symbol: "NVDA",
          name: "NVIDIA",
          kind: "equity",
          icon: "https://flare.mcxross.xyz/api/assets/v1/icons/nvda.svg",
          source: "curated",
        },
      ],
    });

    expect(parsed).not.toBeNull();
    expect(parsed?.revision).toBe("rev-2026-12-07");
    expect(parsed?.assets.SOL.sha256).toBe(validSha);
    expect(parsed?.assets.BONK.sha256).toBeNull();
    expect(parsed?.assets.BONK.iconUrl).toBe(
      "https://markets.calovan.xyz/v1/assets/icons/bonk-112233445566.webp",
    );

    // Exact & cross-venue symbol resolution
    expect(lookupAssetMetadata(parsed!.assets, "SOL-PERP")?.name).toBe("Solana");
    expect(lookupAssetMetadata(parsed!.assets, "sol/usdc")?.name).toBe("Solana");
    expect(lookupAssetMetadata(parsed!.assets, "1000BONK-PERP")?.name).toBe("Bonk");
    expect(lookupAssetMetadata(parsed!.assets, "kPEPE")?.name).toBe("Pepe");
    expect(lookupAssetMetadata(parsed!.assets, "EQNVDA")?.name).toBe("NVIDIA");
    expect(lookupAssetMetadata(parsed!.assets, "NVDAX")?.name).toBe("NVIDIA");
    expect(lookupAssetMetadata(parsed!.assets, "UNKNOWNXYZ")).toBeNull();

    // Unsupported manifest schema rejected
    expect(parseAssetManifest({ schemaVersion: 2, revision: "x", assets: [] })).toBeNull();
  });

  it("provides deterministic fallback accent colors for known and unknown assets", () => {
    expect(getAssetFallbackColor("SOL-PERP")).toBe("#9945FF");
    expect(getAssetFallbackColor("BTC")).toBe("#F7931A");
    expect(getAssetFallbackColor("CUSTOMTOKEN")).toBe(getAssetFallbackColor("CUSTOMTOKEN"));
    expect(getAssetFallbackColor("CUSTOMTOKEN")).toMatch(/^hsl\(\d+, 68%, 58%\)$/);
  });

  it("invalidates cached catalogs containing legacy untrusted icon hosts before TTL expiry", () => {
    const now = 1_800_000_000_000;
    const legacyCached = {
      revision: "old-rev",
      fetchedAtMs: now - 60_000,
      assets: {
        PEPE: {
          symbol: "PEPE",
          name: "Pepe",
          kind: "crypto",
          iconUrl: "https://markets.mcxross.xyz/v1/assets/icons/pepe-998877665544.png",
          sha256: null,
        },
      },
    };
    const migratedCached = {
      revision: "new-rev",
      fetchedAtMs: now - 60_000,
      assets: {
        PEPE: {
          symbol: "PEPE",
          name: "Pepe",
          kind: "crypto",
          iconUrl: "https://markets.calovan.xyz/v1/assets/icons/pepe-998877665544.png",
          sha256: null,
        },
        NVDA: {
          symbol: "NVDA",
          name: "NVIDIA",
          kind: "equity",
          iconUrl: "https://flare.mcxross.xyz/api/assets/v1/icons/nvda.svg",
          sha256: null,
        },
      },
    };

    expect(hasUntrustedAssetIcon(legacyCached)).toBe(true);
    expect(isCatalogStale(legacyCached, now)).toBe(true);
    expect(hasUntrustedAssetIcon(migratedCached)).toBe(false);
    expect(isCatalogStale(migratedCached, now)).toBe(false);
  });
});
