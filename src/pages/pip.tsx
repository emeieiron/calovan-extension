import { useCallback, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { createRoot } from "react-dom/client";
import {
  PIP_FULL_HEIGHT,
  PIP_FULL_WIDTH,
  PIP_MINI_HEIGHT,
  PIP_MINI_WIDTH,
} from "../background/autoPipPolicy";
import { normalizeBaseSymbol } from "../shared/roomReducer";
import { CalovanLogo } from "../ui/CalovanLogo";
import type { CalovanMainTab } from "../ui/CalovanAppShell";
import { PhoenixPipTerminal } from "../ui/PhoenixPipTerminal";
import type { PredictViewMode } from "../ui/PredictPanel";
import { useDocumentPip } from "../ui/useDocumentPip";
import { useExtensionState } from "../ui/useExtensionState";
import "../styles/calovan.css";

function StandalonePipApp() {
  const { snapshot, sendMessage } = useExtensionState("calovan-standalone-pip");

  const { initialSymbol, initialMode, defaultTab, defaultPredictCategory } = useMemo(() => {
    let sym = snapshot.room?.marketSymbol || "SOL";
    let mode: "mini" | "full" = "full";
    let tab: CalovanMainTab = "perps";
    let cat: PredictViewMode | undefined;
    try {
      const params = new URLSearchParams(window.location.search);
      const fromUrl = params.get("symbol");
      if (fromUrl) {
        const clean = normalizeBaseSymbol(fromUrl);
        if (clean) sym = clean;
      }
      if (params.get("mode") === "mini" || params.get("auto") === "1") {
        mode = "mini";
      }
      const tabParam = params.get("tab");
      if (tabParam === "predict" || tabParam === "room" || tabParam === "perps") {
        tab = tabParam;
      }
      const catParam = params.get("cat") as PredictViewMode | null;
      const validCats: PredictViewMode[] = [
        "5m",
        "trending",
        "world",
        "sports",
        "macro",
        "culture",
        "tech",
      ];
      if (catParam && validCats.includes(catParam)) cat = catParam;
    } catch {}
    return { initialSymbol: sym, initialMode: mode, defaultTab: tab, defaultPredictCategory: cat };
  }, [snapshot.room?.marketSymbol]);

  const [pipMode, setPipMode] = useState<"mini" | "full">(initialMode);

  const docPip = useDocumentPip({
    width: pipMode === "mini" ? PIP_MINI_WIDTH : PIP_FULL_WIDTH,
    height: pipMode === "mini" ? PIP_MINI_HEIGHT : PIP_FULL_HEIGHT,
    title: `${initialSymbol} · Calovan`,
  });

  const handleRequestModeResize = useCallback(
    (nextMode: "mini" | "full") => {
      setPipMode(nextMode);
      const targetW = nextMode === "mini" ? PIP_MINI_WIDTH : PIP_FULL_WIDTH;
      const targetH = nextMode === "mini" ? PIP_MINI_HEIGHT : PIP_FULL_HEIGHT;

      if (docPip.isOpen) {
        // Must run synchronously inside user click gesture for Chrome Document PiP
        docPip.resizePip(targetW, targetH);
        return;
      }

      // Standalone popup window: add macOS/Windows titlebar allowance (~28px)
      const popupH = nextMode === "mini" ? PIP_MINI_HEIGHT + 28 : PIP_FULL_HEIGHT + 28;
      try {
        if (typeof chrome !== "undefined" && chrome.windows?.getCurrent && chrome.windows?.update) {
          chrome.windows.getCurrent((win) => {
            if (win?.id !== undefined) {
              void chrome.windows.update(win.id, { width: targetW, height: popupH });
            }
          });
        } else {
          window.resizeTo(targetW, popupH);
        }
      } catch {}
    },
    [docPip],
  );

  const handlePinOnTop = async () => {
    const targetW = pipMode === "mini" ? PIP_MINI_WIDTH : PIP_FULL_WIDTH;
    const targetH = pipMode === "mini" ? PIP_MINI_HEIGHT : PIP_FULL_HEIGHT;
    const opened = await docPip.openPip({ width: targetW, height: targetH });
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
          className="cal-flat-stage"
          data-calovan-theme="flat"
          style={{
            height: "100%",
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center",
            gap: 10,
            padding: 20,
            textAlign: "center",
          }}
        >
          <CalovanLogo size={34} framed />
          <div style={{ fontSize: 13, fontWeight: 600 }}>Pinned Always-On-Top</div>
          <div style={{ fontSize: 11, color: "#8B93A1", maxWidth: 260, lineHeight: 1.45 }}>
            Keep this small host window open while Calovan floats above all tabs and apps.
          </div>
          <button
            type="button"
            className="cal-pill-btn cal-btn-outline"
            style={{ height: 32, padding: "0 14px", fontSize: 12 }}
            onClick={handleCloseDocPip}
          >
            Return to window
          </button>
        </div>
        {createPortal(
          <PhoenixPipTerminal
            snapshot={snapshot}
            initialMarketSymbol={initialSymbol}
            initialMode={pipMode}
            defaultTab={defaultTab}
            defaultPredictCategory={defaultPredictCategory}
            onRequestModeResize={handleRequestModeResize}
            pipWindow={docPip.pipWindow}
            onSendMessage={sendMessage}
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
      initialMode={pipMode}
      defaultTab={defaultTab}
      defaultPredictCategory={defaultPredictCategory}
      onRequestModeResize={handleRequestModeResize}
      pipWindow={window}
      onSendMessage={sendMessage}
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
