import { useMemo } from "react";
import { createPortal } from "react-dom";
import { createRoot } from "react-dom/client";
import { PictureInPicture2 } from "lucide-react";
import type { OrderPrefillRequest, OrderPrefillResult } from "../shared/extensionMessages";
import { normalizeBaseSymbol } from "../shared/roomReducer";
import { PhoenixPipTerminal } from "../ui/PhoenixPipTerminal";
import { useDocumentPip } from "../ui/useDocumentPip";
import { useExtensionState } from "../ui/useExtensionState";
import "../styles/calovan.css";

function StandalonePipApp() {
  const { snapshot, sendMessage } = useExtensionState("calovan-standalone-pip");

  const initialSymbol = useMemo(() => {
    try {
      const params = new URLSearchParams(window.location.search);
      const fromUrl = params.get("symbol");
      if (fromUrl) {
        const clean = normalizeBaseSymbol(fromUrl);
        if (clean) return clean;
      }
    } catch {}
    return snapshot.room?.marketSymbol || "SOL";
  }, [snapshot.room?.marketSymbol]);

  const docPip = useDocumentPip({
    width: 396,
    height: 616,
    title: `${initialSymbol} · Calovan Phoenix PiP`,
  });

  const executeOrder = async (
    request: OrderPrefillRequest,
  ): Promise<OrderPrefillResult | undefined> => {
    const res = await sendMessage({ type: "APPLY_SETUP_TO_TAB", prefill: request });
    if (res?.ok && res.prefill) return res.prefill;
    return undefined;
  };

  const handlePinOnTop = async () => {
    const opened = await docPip.openPip();
    if (opened) {
      void sendMessage({ type: "SET_DOCUMENT_PIP_OPEN", open: true });
    }
  };

  const handleCloseDocPip = () => {
    docPip.closePip();
    void sendMessage({ type: "SET_DOCUMENT_PIP_OPEN", open: false });
  };

  if (docPip.isOpen && docPip.pipContainer) {
    return (
      <>
        <div
          style={{
            height: "100%",
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center",
            gap: 10,
            padding: 20,
            textAlign: "center",
            background: "#000000",
          }}
        >
          <PictureInPicture2 size={24} color="#64D9E7" />
          <div style={{ fontSize: 13, fontWeight: 600 }}>Pinned Always-On-Top</div>
          <div style={{ fontSize: 11, color: "#8B8D89", maxWidth: 260, lineHeight: 1.45 }}>
            Keep this small host window open in the background while your Always-On-Top Phoenix PiP floats above all tabs and apps.
          </div>
          <button
            type="button"
            className="cal-pill-btn cal-btn-outline"
            style={{ height: 32, padding: "0 14px", fontSize: 12 }}
            onClick={handleCloseDocPip}
          >
            Return to popup window
          </button>
        </div>
        {createPortal(
          <PhoenixPipTerminal
            snapshot={snapshot}
            initialMarketSymbol={initialSymbol}
            pipWindow={docPip.pipWindow}
            onSendMessage={sendMessage}
            onExecuteOrder={executeOrder}
            onFocusPhoenixTab={(sym) => {
              void sendMessage({ type: "FOCUS_PHOENIX_TAB", symbol: sym });
            }}
            onClose={handleCloseDocPip}
          />,
          docPip.pipContainer,
        )}
      </>
    );
  }

  return (
    <PhoenixPipTerminal
      snapshot={snapshot}
      initialMarketSymbol={initialSymbol}
      pipWindow={window}
      onSendMessage={sendMessage}
      onExecuteOrder={executeOrder}
      onFocusPhoenixTab={(sym) => {
        void sendMessage({ type: "FOCUS_PHOENIX_TAB", symbol: sym });
      }}
      onPinOnTop={docPip.supported ? () => void handlePinOnTop() : undefined}
      onClose={() => window.close()}
    />
  );
}

const rootEl = document.getElementById("root");
if (rootEl) {
  createRoot(rootEl).render(<StandalonePipApp />);
}
