import {
  PhoenixTradingViewBridge,
  type TvQuickToolAction,
  type TvSyncStatePayload,
} from "./tradingViewBridge";

interface WalletStandardAccount {
  address: string;
  chains?: readonly string[];
}

interface WalletStandardWallet {
  name: string;
  chains?: readonly string[];
  accounts?: readonly WalletStandardAccount[];
  features: Record<string, unknown>;
}

const BASE58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

function bytesToBase58(bytes: Uint8Array): string {
  if (bytes.length === 0) return "";
  const digits = [0];
  for (let i = 0; i < bytes.length; i++) {
    let carry = bytes[i];
    for (let j = 0; j < digits.length; j++) {
      carry += digits[j] << 8;
      digits[j] = carry % 58;
      carry = (carry / 58) | 0;
    }
    while (carry > 0) {
      digits.push(carry % 58);
      carry = (carry / 58) | 0;
    }
  }
  let leadingZeros = "";
  for (let i = 0; i < bytes.length && bytes[i] === 0; i++) leadingZeros += "1";
  let encoded = "";
  for (let i = digits.length - 1; i >= 0; i--) encoded += BASE58_ALPHABET[digits[i]];
  return leadingZeros + encoded;
}

/**
 * MAIN-world bridge injected strictly on phoenix.trade:
 * - Watches Next.js SPA history navigation and notifies the isolated content script.
 * - Discovers connected Solana public keys (Wallet Standard + legacy providers) on READ_WALLET.
 * - Signs explicit user-initiated Jupiter Prediction API transactions via Solana Wallet Standard
 *   (always invoking the user's browser wallet confirmation popup; never holds private keys).
 * - Hooks directly into Phoenix's same-origin embedded TradingView Charting Library iframe.
 */
(() => {
  const SOURCE = "calovan-page-bridge";
  const CONTENT_SOURCE = "calovan-content";

  // Discover Solana Wallet Standard browser extensions (Phantom, Solflare, Backpack, etc.)
  const standardWallets = new Set<WalletStandardWallet>();
  const registerWallet = (...wallets: WalletStandardWallet[]) => {
    for (const w of wallets) {
      if (w && typeof w === "object" && w.features) {
        standardWallets.add(w);
      }
    }
    return () => {
      for (const w of wallets) standardWallets.delete(w);
    };
  };

  window.addEventListener("wallet-standard:register-wallet", (event) => {
    const detail = (event as CustomEvent<(api: { register: typeof registerWallet }) => void>).detail;
    if (typeof detail === "function") {
      try {
        detail({ register: registerWallet });
      } catch {}
    }
  });
  try {
    window.dispatchEvent(
      new CustomEvent("wallet-standard:app-ready", {
        detail: { register: registerWallet },
      }),
    );
  } catch {}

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
    // 1. Check Solana Wallet Standard registered accounts first
    for (const w of standardWallets) {
      const acct = w.accounts?.[0]?.address;
      if (acct && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(acct)) {
        return acct;
      }
    }

    // 2. Fallback to legacy provider globals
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

  async function signJupiterTransaction(
    transactionBase64: string,
    sendDirectly: boolean,
  ): Promise<{
    signedTransactionBase64?: string;
    signature?: string;
    walletAddress?: string;
    error?: string;
  }> {
    const txBytes = base64ToBytes(transactionBase64);
    const featureKey = sendDirectly
      ? "solana:signAndSendTransaction"
      : "solana:signTransaction";

    const candidates = Array.from(standardWallets).filter((w) => Boolean(w.features?.[featureKey]));
    // Prefer a wallet that already has a connected Solana account
    const wallet =
      candidates.find((w) => (w.accounts?.length ?? 0) > 0) ??
      candidates[0] ??
      Array.from(standardWallets).find(
        (w) =>
          Boolean(w.features?.["solana:signAndSendTransaction"]) ||
          Boolean(w.features?.["solana:signTransaction"]),
      );

    if (!wallet) {
      return {
        error: "No Solana browser wallet (Phantom, Solflare, or Backpack) detected on this tab.",
      };
    }

    try {
      let account = wallet.accounts?.[0];
      if (!account) {
        const connectFeat = wallet.features["standard:connect"] as
          | { connect: () => Promise<{ accounts: readonly WalletStandardAccount[] }> }
          | undefined;
        if (connectFeat?.connect) {
          const connected = await connectFeat.connect();
          account = connected.accounts?.[0] ?? wallet.accounts?.[0];
        }
      }
      if (!account) {
        return { error: `Unlock and connect ${wallet.name} to sign this transaction.` };
      }

      if (sendDirectly && wallet.features["solana:signAndSendTransaction"]) {
        const feat = wallet.features["solana:signAndSendTransaction"] as {
          signAndSendTransaction: (input: {
            account: WalletStandardAccount;
            chain: string;
            transaction: Uint8Array;
          }) => Promise<Array<{ signature: Uint8Array }>>;
        };
        const [out] = await feat.signAndSendTransaction({
          account,
          chain: "solana:mainnet",
          transaction: txBytes,
        });
        return {
          signature: out?.signature ? bytesToBase58(out.signature) : undefined,
          walletAddress: account.address,
        };
      }

      if (wallet.features["solana:signTransaction"]) {
        const feat = wallet.features["solana:signTransaction"] as {
          signTransaction: (input: {
            account: WalletStandardAccount;
            chain: string;
            transaction: Uint8Array;
          }) => Promise<Array<{ signedTransaction: Uint8Array }>>;
        };
        const [out] = await feat.signTransaction({
          account,
          chain: "solana:mainnet",
          transaction: txBytes,
        });
        if (!out?.signedTransaction) {
          return { error: "Wallet did not return a signed transaction." };
        }
        return {
          signedTransactionBase64: bytesToBase64(out.signedTransaction),
          walletAddress: account.address,
        };
      }

      return { error: `${wallet.name} does not support Solana transaction signing.` };
    } catch (err) {
      return {
        error: err instanceof Error ? err.message : "Wallet signing cancelled or failed.",
      };
    }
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
          transactionBase64?: string;
          sendDirectly?: boolean;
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

    if (data.type === "SIGN_JUPITER_TX" && data.transactionBase64) {
      void signJupiterTransaction(data.transactionBase64, Boolean(data.sendDirectly)).then(
        (result) => {
          window.postMessage(
            {
              source: SOURCE,
              type: "SIGN_JUPITER_TX_RESULT",
              requestId: data.requestId,
              ...result,
            },
            "*",
          );
        },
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
