import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { PictureInPicture2 } from "lucide-react";
import type { UiToBackgroundMessage } from "../shared/extensionMessages";
import { AssetIcon } from "../ui/AssetIcon";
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
    <div style={{ padding: 16, background: "#000000", minHeight: 420, display: "flex", flexDirection: "column", gap: 12 }}>
      <button
        type="button"
        className="cal-pill-btn cal-btn-outline"
        style={{ width: "100%", height: 34, fontSize: 12, color: "#64D9E7", borderColor: "rgba(100,217,231,0.35)" }}
        onClick={() => {
          void sendRawMessage({
            type: "OPEN_STANDALONE_PIP",
            symbol: snapshot.room?.marketSymbol || activeMarket,
          }).then(() => window.close());
        }}
      >
        <PictureInPicture2 size={14} />
        <AssetIcon symbol={snapshot.room?.marketSymbol || activeMarket} size={15} />
        <span>Open {snapshot.room?.marketSymbol || activeMarket} PiP Window</span>
      </button>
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
