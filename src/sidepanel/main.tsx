import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { RoomPanel } from "../ui/RoomPanel";
import { useExtensionState } from "../ui/useExtensionState";
import { phoenixSiteAdapter } from "../venues/phoenix/phoenixAdapter";
import "../styles/calovan.css";

function SidePanelApp() {
  const { snapshot, sendMessage } = useExtensionState("calovan-sidepanel");
  const [activeMarket, setActiveMarket] = useState("SOL");
  const [onPhoenix, setOnPhoenix] = useState(false);

  useEffect(() => {
    const syncActiveTab = async () => {
      try {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (tab?.url) {
          setOnPhoenix(phoenixSiteAdapter.matchesUrl(tab.url));
          const ctx = phoenixSiteAdapter.parseMarketFromUrl(tab.url);
          if (ctx) setActiveMarket(ctx.marketSymbol);
        }
      } catch {}
    };

    void syncActiveTab();
    const onTabActivated = () => void syncActiveTab();
    const onTabUpdated = () => void syncActiveTab();
    chrome.tabs.onActivated.addListener(onTabActivated);
    chrome.tabs.onUpdated.addListener(onTabUpdated);

    return () => {
      chrome.tabs.onActivated.removeListener(onTabActivated);
      chrome.tabs.onUpdated.removeListener(onTabUpdated);
    };
  }, []);

  return (
    <div style={{ padding: 16, background: "#000000", minHeight: "100vh" }}>
      <RoomPanel
        snapshot={snapshot}
        currentMarketSymbol={activeMarket}
        onSendMessage={async (m) => {
          await sendMessage(m);
        }}
        showOpenPhoenixButton={!onPhoenix}
      />
    </div>
  );
}

const rootEl = document.getElementById("root");
if (rootEl) {
  createRoot(rootEl).render(<SidePanelApp />);
}
