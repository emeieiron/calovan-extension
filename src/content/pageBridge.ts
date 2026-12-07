import {
  PhoenixTradingViewBridge,
  type TvQuickToolAction,
  type TvSyncStatePayload,
} from "./tradingViewBridge";

/**
 * MAIN-world bridge injected strictly on phoenix.trade:
 * - Watches Next.js SPA history navigation and notifies the isolated content script.
 * - Reads only the connected Solana public key (base58) on explicit READ_WALLET requests
 *   (never invokes signTransaction or mutates page transactions).
 * - Hooks directly into Phoenix's same-origin embedded TradingView Charting Library iframe
 *   for native two-way drawing sync, position lines, timeframe sync, and laser pointers.
 */
(() => {
  const SOURCE = "calovan-page-bridge";
  const CONTENT_SOURCE = "calovan-content";

  function notifyUrl(): void {
    window.postMessage({ source: SOURCE, type: "URL_CHANGED", url: window.location.href }, "*");
  }

  const origPush = history.pushState.bind(history);
  history.pushState = function (...args: Parameters<History["pushState"]>) {
    const res = origPush(...args);
    notifyUrl();
    return res;
  };

  const origReplace = history.replaceState.bind(history);
  history.replaceState = function (...args: Parameters<History["replaceState"]>) {
    const res = origReplace(...args);
    notifyUrl();
    return res;
  };

  window.addEventListener("popstate", notifyUrl);

  function extractPublicKey(): string | null {
    const w = window as unknown as Record<string, unknown>;
    const candidates: unknown[] = [
      w.solflare,
      (w.phantom as Record<string, unknown> | undefined)?.solana,
      w.solana,
      w.backpack,
    ];

    for (const provider of candidates) {
      if (!provider || typeof provider !== "object") continue;
      const pk = (provider as { publicKey?: { toBase58?: () => string; toString?: () => string } })
        .publicKey;
      if (!pk) continue;
      const addr =
        typeof pk.toBase58 === "function"
          ? pk.toBase58()
          : typeof pk.toString === "function"
            ? pk.toString()
            : null;
      if (addr && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(addr)) {
        return addr;
      }
    }
    return null;
  }

  const tvBridge = new PhoenixTradingViewBridge();
  tvBridge.start();

  window.addEventListener("message", (event) => {
    if (event.source !== window) return;
    const data = event.data as
      | {
          source?: string;
          type?: string;
          requestId?: string;
          payload?: unknown;
        }
      | null;
    if (!data || data.source !== CONTENT_SOURCE) return;

    if (data.type === "READ_WALLET") {
      window.postMessage(
        {
          source: SOURCE,
          type: "WALLET_RESULT",
          requestId: data.requestId,
          address: extractPublicKey(),
        },
        "*",
      );
      return;
    }

    if (data.type === "TV_REQUEST_STATUS") {
      tvBridge.broadcastStatus();
      return;
    }

    if (data.type === "TV_SYNC_STATE" && data.payload) {
      tvBridge.handleSyncState(data.payload as TvSyncStatePayload);
      return;
    }

    if (data.type === "TV_QUICK_TOOL" && data.payload) {
      void tvBridge.handleQuickTool(data.payload as TvQuickToolAction);
    }
  });
})();
