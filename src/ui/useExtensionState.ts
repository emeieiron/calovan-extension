import { useCallback, useEffect, useRef, useState } from "react";
import { shouldApplySnapshot } from "../background/stateStore";
import type {
  BackgroundResponse,
  BackgroundToUiMessage,
  OrderPrefillRequest,
  OrderPrefillResult,
  UiToBackgroundMessage,
} from "../shared/extensionMessages";
import {
  DEFAULT_PIP_WALLET_STATUS,
  DEFAULT_PREFERENCES,
  type ExtensionStateSnapshot,
} from "../shared/roomTypes";
import { STORAGE_PREFS_KEY, STORAGE_SESSION_STATE_KEY } from "../shared/storageKeys";

export const EMPTY_EXTENSION_STATE: ExtensionStateSnapshot = {
  stateVersion: 0,
  sessionGeneration: 0,
  room: null,
  busy: false,
  error: null,
  voice: {
    status: "IDLE",
    micMuted: true,
    error: null,
    activeSpeakerId: null,
    unmutedParticipantIds: [],
  },
  preferences: DEFAULT_PREFERENCES,
  pipWallet: DEFAULT_PIP_WALLET_STATUS,
  markPrices: {},
};

interface UseExtensionStateOptions {
  onPrefillOrderForm?: (
    prefill: OrderPrefillRequest,
  ) => Promise<OrderPrefillResult | void> | OrderPrefillResult | void;
  onSignJupiterTx?: (params: {
    transactionBase64: string;
    sendDirectly: boolean;
  }) => Promise<{ signedTransactionBase64?: string; signature?: string; error?: string }>;
  onReadWalletFromTab?: () => Promise<string | null>;
}

/**
 * Unified, MV3-resilient state hook shared by the Phoenix in-page overlay, toolbar popup,
 * and Chrome Side Panel across multiple open browser windows.
 *
 * Guarantees consistency via:
 * 1. Persistent chrome.runtime.Port with automatic backoff reconnect when the MV3 SW idles/restarts.
 * 2. Direct chrome.runtime.onMessage STATE_SNAPSHOT reception (for multi-tab SW pushes).
 * 3. Immediate GET_STATE re-hydration on mount, port reconnect, window focus, and visibilitychange.
 * 4. Monotonic stateVersion / sessionGeneration ordering so out-of-order snapshots never regress UI.
 */
export function useExtensionState(
  portName: string,
  options: UseExtensionStateOptions = {},
): {
  snapshot: ExtensionStateSnapshot;
  sendMessage: (msg: UiToBackgroundMessage) => Promise<BackgroundResponse | undefined>;
} {
  const [snapshot, setSnapshot] = useState<ExtensionStateSnapshot>(EMPTY_EXTENSION_STATE);
  const latestRef = useRef<ExtensionStateSnapshot>(EMPTY_EXTENSION_STATE);
  const prefillRef = useRef(options.onPrefillOrderForm);
  prefillRef.current = options.onPrefillOrderForm;
  const signJupiterRef = useRef(options.onSignJupiterTx);
  signJupiterRef.current = options.onSignJupiterTx;
  const readWalletRef = useRef(options.onReadWalletFromTab);
  readWalletRef.current = options.onReadWalletFromTab;

  const applyIncoming = useCallback((incoming: ExtensionStateSnapshot) => {
    if (!shouldApplySnapshot(latestRef.current, incoming)) return;
    latestRef.current = incoming;
    setSnapshot(incoming);
  }, []);

  const hydrateFromBackground = useCallback(async () => {
    try {
      if (!chrome?.runtime?.id) return;
      const res = (await chrome.runtime.sendMessage({
        type: "GET_STATE",
      } satisfies UiToBackgroundMessage)) as BackgroundResponse | undefined;
      if (res?.ok && res.state) {
        applyIncoming(res.state);
      }
    } catch {
      // Extension context may be reloading
    }
  }, [applyIncoming]);

  useEffect(() => {
    let disposed = false;
    let activePort: chrome.runtime.Port | null = null;
    let reconnectTimer: number | null = null;
    let reconnectDelay = 250;

    const handleUiMessage = (msg: BackgroundToUiMessage) => {
      if (!msg || typeof msg.type !== "string") return;
      if (msg.type === "STATE_SNAPSHOT") {
        applyIncoming(msg.state);
      } else if (msg.type === "PREFILL_ORDER_FORM") {
        prefillRef.current?.(msg.prefill);
      }
    };

    const connectPort = () => {
      if (disposed) return;
      try {
        if (!chrome?.runtime?.id) return;
        const port = chrome.runtime.connect({ name: portName });
        activePort = port;
        reconnectDelay = 250;

        port.onMessage.addListener((msg: BackgroundToUiMessage) => {
          handleUiMessage(msg);
        });

        port.onDisconnect.addListener(() => {
          if (activePort === port) activePort = null;
          if (disposed || !chrome?.runtime?.id) return;
          const wait = reconnectDelay;
          reconnectDelay = Math.min(3_000, Math.round(reconnectDelay * 1.8));
          reconnectTimer = window.setTimeout(() => {
            reconnectTimer = null;
            connectPort();
            void hydrateFromBackground();
          }, wait);
        });
      } catch {
        if (disposed || !chrome?.runtime?.id) return;
        reconnectTimer = window.setTimeout(() => {
          reconnectTimer = null;
          connectPort();
        }, reconnectDelay);
      }
    };

    connectPort();
    void hydrateFromBackground();

    const onDirectMessage = (
      msg: BackgroundToUiMessage,
      _sender: chrome.runtime.MessageSender,
      sendResponse: (res?: unknown) => void,
    ) => {
      if (!msg || typeof msg.type !== "string") return;
      if (msg.type === "STATE_SNAPSHOT") {
        applyIncoming(msg.state);
        return;
      }
      if (msg.type === "PREFILL_ORDER_FORM" && prefillRef.current) {
        void Promise.resolve(prefillRef.current(msg.prefill)).then((result) => {
          sendResponse(result ? { ok: true, prefill: result } : { ok: true });
        });
        return true;
      }
      if (msg.type === "SIGN_JUPITER_TX" && signJupiterRef.current) {
        void Promise.resolve(
          signJupiterRef.current({
            transactionBase64: msg.transactionBase64,
            sendDirectly: msg.sendDirectly,
          }),
        ).then((result) => {
          sendResponse(result);
        });
        return true;
      }
      if (msg.type === "READ_WALLET_FROM_TAB" && readWalletRef.current) {
        void Promise.resolve(readWalletRef.current()).then((address) => {
          sendResponse({ address });
        });
        return true;
      }
    };
    chrome?.runtime?.onMessage?.addListener(onDirectMessage);

    const onFocusOrVisible = () => {
      if (document.visibilityState === "hidden") return;
      if (!activePort) connectPort();
      void hydrateFromBackground();
    };
    window.addEventListener("focus", onFocusOrVisible);
    document.addEventListener("visibilitychange", onFocusOrVisible);

    // Also listen to storage changes (prefs or session updates across windows)
    const onStorageChanged = (
      changes: Record<string, chrome.storage.StorageChange>,
      areaName: string,
    ) => {
      if (
        (areaName === "local" && changes[STORAGE_PREFS_KEY]) ||
        (areaName === "session" && changes[STORAGE_SESSION_STATE_KEY])
      ) {
        void hydrateFromBackground();
      }
    };
    chrome?.storage?.onChanged?.addListener(onStorageChanged);

    return () => {
      disposed = true;
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      chrome?.runtime?.onMessage?.removeListener(onDirectMessage);
      window.removeEventListener("focus", onFocusOrVisible);
      document.removeEventListener("visibilitychange", onFocusOrVisible);
      chrome?.storage?.onChanged?.removeListener(onStorageChanged);
      try {
        activePort?.disconnect();
      } catch {}
      activePort = null;
    };
  }, [portName, applyIncoming, hydrateFromBackground]);

  const sendMessage = useCallback(
    async (msg: UiToBackgroundMessage): Promise<BackgroundResponse | undefined> => {
      try {
        if (!chrome?.runtime?.id) return undefined;
        const res = (await chrome.runtime.sendMessage(msg)) as
          | (BackgroundResponse & { state?: ExtensionStateSnapshot })
          | undefined;
        if (res && "state" in res && res.state) {
          applyIncoming(res.state);
        }
        return res;
      } catch {
        return undefined;
      }
    },
    [applyIncoming],
  );

  return { snapshot, sendMessage };
}
