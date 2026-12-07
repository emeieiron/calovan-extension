import { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { createRoot } from "react-dom/client";
import {
  PIP_FULL_HEIGHT,
  PIP_FULL_WIDTH,
  PIP_MINI_HEIGHT,
  PIP_MINI_WIDTH,
} from "../background/autoPipPolicy";
import { CalovanAppShell } from "../ui/CalovanAppShell";
import { PhoenixPipTerminal } from "../ui/PhoenixPipTerminal";
import { useDocumentPip } from "../ui/useDocumentPip";
import { useExtensionState } from "../ui/useExtensionState";
import { phoenixSiteAdapter } from "../venues/phoenix/phoenixAdapter";
import "../styles/calovan.css";

function SidePanelApp() {
  const { snapshot, sendMessage } = useExtensionState("calovan-sidepanel");
  const [activeMarket, setActiveMarket] = useState("SOL");
  const [pipMode, setPipMode] = useState<"mini" | "full">("full");

  const pip = useDocumentPip({
    width: PIP_FULL_WIDTH,
    height: PIP_FULL_HEIGHT,
    title: `${snapshot.room?.marketSymbol || activeMarket} · Calovan`,
  });

  useEffect(() => {
    void sendMessage({ type: "SET_DOCUMENT_PIP_OPEN", open: pip.isOpen });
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

  const handleRequestModeResize = useCallback(
    (nextMode: "mini" | "full") => {
      setPipMode(nextMode);
      pip.resizePip(
        nextMode === "mini" ? PIP_MINI_WIDTH : PIP_FULL_WIDTH,
        nextMode === "mini" ? PIP_MINI_HEIGHT : PIP_FULL_HEIGHT,
      );
    },
    [pip],
  );

  const handleToggleFullPip = useCallback(() => {
    if (pip.isOpen) {
      pip.closePip();
      return;
    }
    setPipMode("full");
    void pip.openPip({ width: PIP_FULL_WIDTH, height: PIP_FULL_HEIGHT });
  }, [pip]);

  const handlePinRoomFollow = useCallback(() => {
    if (pip.isOpen && pipMode === "mini") {
      pip.closePip();
      return;
    }
    setPipMode("mini");
    void pip.openPip({ width: PIP_MINI_WIDTH, height: PIP_MINI_HEIGHT });
  }, [pip, pipMode]);

  return (
    <>
      <CalovanAppShell
        snapshot={snapshot}
        currentMarketSymbol={activeMarket}
        surface="sidepanel"
        defaultTab="trade"
        onSendMessage={sendMessage}
        onPopOutPip={pip.supported ? handleToggleFullPip : undefined}
        onPinRoomFollow={pip.supported ? handlePinRoomFollow : undefined}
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
            initialMode={pipMode}
            onRequestModeResize={handleRequestModeResize}
            pipWindow={pip.pipWindow}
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
