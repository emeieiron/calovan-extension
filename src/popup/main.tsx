import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import type { UiToBackgroundMessage } from "../shared/extensionMessages";
import { CalovanAppShell } from "../ui/CalovanAppShell";
import { useExtensionState } from "../ui/useExtensionState";
import { phoenixSiteAdapter } from "../venues/phoenix/phoenixAdapter";
import "../styles/calovan.css";

function PopupApp() {
  const { snapshot, sendMessage: sendRawMessage } = useExtensionState("calovan-popup");
  const [activeMarket, setActiveMarket] = useState("SOL");
  const [windowId, setWindowId] = useState<number | undefined>(undefined);

  useEffect(() => {
    void (async () => {
      try {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (tab?.windowId !== undefined) setWindowId(tab.windowId);
        if (tab?.url) {
          const ctx = phoenixSiteAdapter.parseMarketFromUrl(tab.url);
          if (ctx) setActiveMarket(ctx.marketSymbol);
        }
      } catch {}
    })();
  }, []);

  const sendMessage = async (msg: UiToBackgroundMessage) => {
    if (msg.type === "OPEN_SIDE_PANEL" && windowId !== undefined && chrome.sidePanel?.open) {
      await chrome.sidePanel.open({ windowId });
      window.close();
      return;
    }
    return sendRawMessage(msg);
  };

  return (
    <CalovanAppShell
      snapshot={snapshot}
      currentMarketSymbol={activeMarket}
      surface="popup"
      defaultTab="trade"
      onSendMessage={sendMessage}
      onOpenSidePanel={() => void sendMessage({ type: "OPEN_SIDE_PANEL" })}
      onPopOutPip={() => {
        void sendRawMessage({
          type: "OPEN_STANDALONE_PIP",
          symbol: snapshot.room?.marketSymbol || activeMarket,
        }).then(() => window.close());
      }}
      onFocusPhoenixTab={(sym) => {
        void sendRawMessage({ type: "OPEN_PHOENIX_MARKET", symbol: sym }).then(() =>
          window.close(),
        );
      }}
    />
  );
}

const rootEl = document.getElementById("root");
if (rootEl) {
  createRoot(rootEl).render(<PopupApp />);
}
