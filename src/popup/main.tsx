import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import type { UiToBackgroundMessage } from "../shared/extensionMessages";
import { RoomPanel } from "../ui/RoomPanel";
import { useExtensionState } from "../ui/useExtensionState";
import { phoenixSiteAdapter } from "../venues/phoenix/phoenixAdapter";
import "../styles/calovan.css";

function PopupApp() {
  const { snapshot, sendMessage: sendRawMessage } = useExtensionState("calovan-popup");
  const [activeMarket, setActiveMarket] = useState("SOL");
  const [onPhoenix, setOnPhoenix] = useState(false);
  const [windowId, setWindowId] = useState<number | undefined>(undefined);

  useEffect(() => {
    void (async () => {
      try {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (tab?.windowId !== undefined) setWindowId(tab.windowId);
        if (tab?.url) {
          setOnPhoenix(phoenixSiteAdapter.matchesUrl(tab.url));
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
    await sendRawMessage(msg);
  };

  return (
    <div style={{ padding: 16, background: "#000000", minHeight: 420 }}>
      <RoomPanel
        snapshot={snapshot}
        currentMarketSymbol={activeMarket}
        onSendMessage={sendMessage}
        showSidePanelAction
        showOpenPhoenixButton={!onPhoenix}
      />
    </div>
  );
}

const rootEl = document.getElementById("root");
if (rootEl) {
  createRoot(rootEl).render(<PopupApp />);
}
