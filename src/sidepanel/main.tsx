import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { createRoot } from "react-dom/client";
import { PIP_FULL_HEIGHT, PIP_FULL_WIDTH } from "../background/autoPipPolicy";
import { CalovanAppShell } from "../ui/CalovanAppShell";
import { PhoenixPipTerminal } from "../ui/PhoenixPipTerminal";
import { useDocumentPip } from "../ui/useDocumentPip";
import { useExtensionState } from "../ui/useExtensionState";
import { phoenixSiteAdapter } from "../venues/phoenix/phoenixAdapter";
import "../styles/calovan.css";

function SidePanelApp() {
  const { snapshot, sendMessage } = useExtensionState("calovan-sidepanel");
  const [activeMarket, setActiveMarket] = useState("SOL");

  const pip = useDocumentPip({
    width: PIP_FULL_WIDTH,
    height: PIP_FULL_HEIGHT,
    title: `${snapshot.room?.marketSymbol || activeMarket} · Calovan`,
  });

  const wasPipOpenRef = useRef(false);
  useEffect(() => {
    if (pip.isOpen && !wasPipOpenRef.current) {
      wasPipOpenRef.current = true;
      void sendMessage({ type: "SET_DOCUMENT_PIP_OPEN", open: true });
    } else if (!pip.isOpen && wasPipOpenRef.current) {
      wasPipOpenRef.current = false;
      void sendMessage({ type: "SET_DOCUMENT_PIP_OPEN", open: false, dismissed: true });
    }
  }, [pip.isOpen, sendMessage]);

  useEffect(() => {
    const syncActiveTab = async () => {
      try {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (tab?.url) {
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

  const handleTogglePip = useCallback(() => {
    if (pip.isOpen) {
      pip.closePip();
      return;
    }
    void pip.openPip({ width: PIP_FULL_WIDTH, height: PIP_FULL_HEIGHT });
  }, [pip]);

  return (
    <>
      <CalovanAppShell
        snapshot={snapshot}
        currentMarketSymbol={activeMarket}
        surface="sidepanel"
        defaultTab="perps"
        onSendMessage={sendMessage}
        onPopOutPip={pip.supported ? handleTogglePip : undefined}
        pipOpen={pip.isOpen}
        onFocusPhoenixTab={(sym) => {
          void sendMessage({ type: "FOCUS_PHOENIX_TAB", symbol: sym });
        }}
      />

      {pip.isOpen &&
        pip.pipContainer &&
        createPortal(
          <PhoenixPipTerminal
            snapshot={snapshot}
            initialMarketSymbol={snapshot.room?.marketSymbol || activeMarket}
            defaultTab={snapshot.room ? "room" : "perps"}
            onSendMessage={sendMessage}
            onFocusPhoenixTab={(sym) => {
              void sendMessage({ type: "FOCUS_PHOENIX_TAB", symbol: sym });
            }}
            onClose={pip.closePip}
          />,
          pip.pipContainer,
        )}
    </>
  );
}

const rootEl = document.getElementById("root");
if (rootEl) {
  createRoot(rootEl).render(<SidePanelApp />);
}
