import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { createRoot } from "react-dom/client";
import { PictureInPicture2 } from "lucide-react";
import type { OrderPrefillRequest, OrderPrefillResult } from "../shared/extensionMessages";
import { AssetIcon } from "../ui/AssetIcon";
import { PhoenixPipTerminal } from "../ui/PhoenixPipTerminal";
import { RoomPanel } from "../ui/RoomPanel";
import { useDocumentPip } from "../ui/useDocumentPip";
import { useExtensionState } from "../ui/useExtensionState";
import { phoenixSiteAdapter } from "../venues/phoenix/phoenixAdapter";
import "../styles/calovan.css";

function SidePanelApp() {
  const { snapshot, sendMessage } = useExtensionState("calovan-sidepanel");
  const [activeMarket, setActiveMarket] = useState("SOL");
  const [onPhoenix, setOnPhoenix] = useState(false);

  const pip = useDocumentPip({
    width: 396,
    height: 616,
    title: `${snapshot.room?.marketSymbol || activeMarket} · Calovan Phoenix PiP`,
  });

  useEffect(() => {
    void sendMessage({ type: "SET_DOCUMENT_PIP_OPEN", open: pip.isOpen });
  }, [pip.isOpen, sendMessage]);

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

  const executePipOrder = async (
    request: OrderPrefillRequest,
  ): Promise<OrderPrefillResult | undefined> => {
    const res = await sendMessage({ type: "APPLY_SETUP_TO_TAB", prefill: request });
    if (res?.ok && res.prefill) return res.prefill;
    return undefined;
  };

  return (
    <div style={{ padding: 16, background: "#000000", minHeight: "100vh", display: "flex", flexDirection: "column", gap: 12 }}>
      {pip.supported && (
        <button
          type="button"
          className="cal-pill-btn cal-btn-outline"
          style={{
            width: "100%",
            height: 36,
            fontSize: 12,
            borderColor: pip.isOpen ? "#64D9E7" : "#2A2A2A",
            color: pip.isOpen ? "#64D9E7" : "#F5F5F5",
          }}
          onClick={() => void pip.togglePip()}
        >
          <PictureInPicture2 size={14} />
          <AssetIcon symbol={snapshot.room?.marketSymbol || activeMarket} size={15} />
          <span>
            {pip.isOpen
              ? `Close ${snapshot.room?.marketSymbol || activeMarket} PiP Window`
              : `Pop Out ${snapshot.room?.marketSymbol || activeMarket} PiP`}
          </span>
        </button>
      )}
      {pip.error && (
        <div style={{ fontSize: 11, color: "#F5B942" }}>{pip.error}</div>
      )}

      <RoomPanel
        snapshot={snapshot}
        currentMarketSymbol={activeMarket}
        onSendMessage={async (m) => {
          await sendMessage(m);
        }}
        showOpenPhoenixButton={!onPhoenix}
      />

      {pip.isOpen &&
        pip.pipContainer &&
        createPortal(
          <PhoenixPipTerminal
            snapshot={snapshot}
            initialMarketSymbol={snapshot.room?.marketSymbol || activeMarket}
            pipWindow={pip.pipWindow}
            onSendMessage={sendMessage}
            onExecuteOrder={executePipOrder}
            onFocusPhoenixTab={(sym) => {
              void sendMessage({ type: "FOCUS_PHOENIX_TAB", symbol: sym });
            }}
            onClose={pip.closePip}
          />,
          pip.pipContainer,
        )}
    </div>
  );
}

const rootEl = document.getElementById("root");
if (rootEl) {
  createRoot(rootEl).render(<SidePanelApp />);
}
