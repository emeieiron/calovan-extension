import type {
  BackgroundResponse,
  PendingCompanionSignRequest,
  UiToBackgroundMessage,
} from "../shared/extensionMessages";

const BRIDGE_SOURCE = "calovan-signer-bridge";
const CONTENT_SOURCE = "calovan-signer-content";

interface DiscoveredWalletInfo {
  name: string;
  connectedAddress: string | null;
}

/**
 * Isolated-world content script injected on https://live.mcxross.xyz/sign*.
 * Fetches the pending Option 1 signing request from the Calovan service worker
 * (keeping transaction payloads out of URLs/logs), drives the compact signer UI,
 * invokes Wallet Standard via signerBridge.ts, and sends the signed result back.
 */
(() => {
  const params = new URLSearchParams(window.location.search);
  const requestId = params.get("req")?.trim() ?? "";

  const venueEl = document.getElementById("calovan-signer-venue");
  const titleEl = document.getElementById("calovan-signer-title");
  const summaryEl = document.getElementById("calovan-signer-summary");
  const walletSelect = document.getElementById("calovan-signer-wallet") as HTMLSelectElement | null;
  const statusEl = document.getElementById("calovan-signer-status");
  const errorEl = document.getElementById("calovan-signer-error");
  const approveBtn = document.getElementById("calovan-signer-btn") as HTMLButtonElement | null;
  const cancelBtn = document.getElementById("calovan-signer-cancel") as HTMLButtonElement | null;

  let pendingReq: PendingCompanionSignRequest | null = null;
  let wallets: DiscoveredWalletInfo[] = [];
  let activeBridgeReqId: string | null = null;
  let completed = false;
  let inFlight = false;
  let autoTriggered = false;

  const setStatus = (text: string) => {
    if (statusEl) statusEl.textContent = text;
  };

  const setError = (text: string | null) => {
    if (!errorEl) return;
    if (text) {
      errorEl.style.display = "block";
      errorEl.textContent = text;
    } else {
      errorEl.style.display = "none";
      errorEl.textContent = "";
    }
  };

  const reportComplete = async (payload: {
    walletAddress?: string;
    signedTransactionBase64?: string;
    signature?: string;
    error?: string;
  }) => {
    if (completed || !requestId) return;
    completed = true;
    await chrome.runtime
      .sendMessage({
        type: "SIGNER_COMPLETE",
        requestId,
        ...payload,
      } satisfies UiToBackgroundMessage)
      .catch(() => {});
  };

  const renderWalletOptions = () => {
    if (!walletSelect) return;
    const prevValue = walletSelect.value;
    walletSelect.replaceChildren();
    if (wallets.length === 0) {
      const opt = document.createElement("option");
      opt.value = "";
      opt.textContent = "Waiting for Phantom / Solflare / Backpack…";
      walletSelect.appendChild(opt);
      walletSelect.disabled = true;
      return;
    }
    for (const w of wallets) {
      const opt = document.createElement("option");
      opt.value = w.name;
      opt.textContent = w.connectedAddress
        ? `${w.name} (${w.connectedAddress.slice(0, 4)}…${w.connectedAddress.slice(-4)})`
        : w.name;
      walletSelect.appendChild(opt);
    }
    if (prevValue && wallets.some((w) => w.name === prevValue)) {
      walletSelect.value = prevValue;
    }
    walletSelect.disabled = false;
  };

  const runWalletAction = () => {
    if (!pendingReq || inFlight || completed) return;
    if (wallets.length === 0) {
      setError(
        "No Solana browser wallet detected yet. Ensure Phantom, Solflare, or Backpack is installed and enabled on this browser.",
      );
      return;
    }
    inFlight = true;
    setError(null);
    if (approveBtn) approveBtn.disabled = true;

    const chosenWallet = walletSelect?.value || wallets[0]?.name;
    const bridgeReqId = `sb-${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
    activeBridgeReqId = bridgeReqId;
    const targetOrigin = window.location.origin;

    if (pendingReq.mode === "connect_only") {
      setStatus(`Waiting for ${chosenWallet} connection approval…`);
      window.postMessage(
        {
          source: CONTENT_SOURCE,
          type: "CONNECT_WALLET",
          requestId: bridgeReqId,
          walletName: chosenWallet,
        },
        targetOrigin,
      );
      return;
    }

    if (!pendingReq.transactionBase64) {
      inFlight = false;
      activeBridgeReqId = null;
      setError("Transaction payload is missing.");
      return;
    }

    setStatus(`Waiting for ${chosenWallet} signature confirmation…`);
    window.postMessage(
      {
        source: CONTENT_SOURCE,
        type: "SIGN_TX",
        requestId: bridgeReqId,
        transactionBase64: pendingReq.transactionBase64,
        sendDirectly: Boolean(pendingReq.sendDirectly),
        walletName: chosenWallet,
      },
      targetOrigin,
    );
  };

  window.addEventListener("message", (event) => {
    if (event.source !== window || event.origin !== window.location.origin) return;
    const data = event.data as
      | {
          source?: string;
          type?: string;
          requestId?: string;
          wallets?: DiscoveredWalletInfo[];
          walletAddress?: string;
          walletName?: string;
          signedTransactionBase64?: string;
          signature?: string;
          error?: string;
        }
      | null;
    if (!data || data.source !== BRIDGE_SOURCE) return;

    if (data.type === "WALLETS_UPDATED" && Array.isArray(data.wallets)) {
      wallets = data.wallets;
      renderWalletOptions();
      if (pendingReq && approveBtn && !inFlight && !completed) {
        approveBtn.disabled = wallets.length === 0;
        if (wallets.length > 0 && !autoTriggered) {
          autoTriggered = true;
          setStatus(`Detected ${wallets[0].name}. Opening wallet prompt…`);
          setTimeout(runWalletAction, 120);
        }
      }
      return;
    }

    if (data.type === "CONNECT_RESULT" || data.type === "SIGN_RESULT") {
      if (!activeBridgeReqId || data.requestId !== activeBridgeReqId) return;
      activeBridgeReqId = null;
      inFlight = false;
      if (data.error) {
        setStatus("Wallet prompt was declined or failed.");
        setError(data.error);
        if (approveBtn) approveBtn.disabled = false;
        return;
      }
      setStatus("Approved! Returning to Calovan PiP…");
      void reportComplete({
        walletAddress: data.walletAddress,
        signedTransactionBase64: data.signedTransactionBase64,
        signature: data.signature,
      }).then(() => {
        setTimeout(() => window.close(), 250);
      });
    }
  });

  approveBtn?.addEventListener("click", () => {
    runWalletAction();
  });

  cancelBtn?.addEventListener("click", () => {
    void reportComplete({ error: "Signing cancelled by user." }).then(() => {
      window.close();
    });
  });

  window.addEventListener("beforeunload", () => {
    if (!completed && requestId) {
      void chrome.runtime
        .sendMessage({
          type: "SIGNER_COMPLETE",
          requestId,
          error: "Signer window closed before approval.",
        } satisfies UiToBackgroundMessage)
        .catch(() => {});
    }
  });

  async function init(): Promise<void> {
    if (!requestId) {
      if (titleEl) titleEl.textContent = "No active sign request";
      setStatus("Trigger a trade from Calovan PiP to open this signer.");
      return;
    }

    try {
      const res = (await chrome.runtime.sendMessage({
        type: "SIGNER_GET_PENDING",
        requestId,
      } satisfies UiToBackgroundMessage)) as BackgroundResponse | undefined;

      if (!res?.ok || !res.pendingSignRequest) {
        if (titleEl) titleEl.textContent = "Sign request expired";
        setStatus("This signing request is no longer active.");
        setError("Close this window and retry from Calovan PiP.");
        return;
      }

      pendingReq = res.pendingSignRequest;
      if (venueEl) {
        venueEl.textContent =
          pendingReq.venue === "phoenix"
            ? "Calovan · Phoenix Perps Signer"
            : pendingReq.venue === "jupiter"
              ? "Calovan · Jupiter 5m Signer"
              : "Calovan · Wallet Signer";
      }
      if (titleEl) titleEl.textContent = pendingReq.title;
      if (summaryEl) summaryEl.textContent = pendingReq.summary;
      if (approveBtn) {
        approveBtn.textContent =
          pendingReq.mode === "connect_only" ? "Connect Wallet" : "Approve & Sign";
      }

      // Ask MAIN-world bridge for discovered wallets
      window.postMessage(
        { source: CONTENT_SOURCE, type: "LIST_WALLETS" },
        window.location.origin,
      );

      if (wallets.length > 0 && !autoTriggered) {
        autoTriggered = true;
        setStatus(`Detected ${wallets[0].name}. Opening wallet prompt…`);
        setTimeout(runWalletAction, 120);
      } else {
        setStatus("Detecting browser wallet (Phantom, Solflare, Backpack)…");
      }
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Could not connect to Calovan extension.",
      );
    }
  }

  void init();
})();
