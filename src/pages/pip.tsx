import { useCallback, useEffect, useMemo, useRef } from "react";
import { createPortal } from "react-dom";
import { createRoot } from "react-dom/client";
import { PIP_FULL_HEIGHT, PIP_FULL_WIDTH } from "../background/autoPipPolicy";
import { normalizeBaseSymbol } from "../shared/roomReducer";
import type { CalovanMainTab } from "../ui/CalovanAppShell";
import { PhoenixPipTerminal } from "../ui/PhoenixPipTerminal";
import type { PredictViewMode } from "../ui/PredictPanel";
import { useDocumentPip } from "../ui/useDocumentPip";
import { useExtensionState } from "../ui/useExtensionState";
import "../styles/calovan.css";

function StandalonePipApp() {
  const { snapshot, sendMessage } = useExtensionState("calovan-standalone-pip");

  const { initialSymbol, defaultTab, defaultPredictCategory, isEmbedded, isDocPipFrame } =
    useMemo(() => {
      let sym = snapshot.room?.marketSymbol || "SOL";
      let tab: CalovanMainTab = snapshot.room ? "room" : "perps";
      let cat: PredictViewMode | undefined;
      let embedded = false;
      let docPipFrame = false;
      try {
        const params = new URLSearchParams(window.location.search);
        embedded = params.get("embedded") === "1";
        docPipFrame = params.get("pip") === "1";
        const fromUrl = params.get("symbol");
        if (fromUrl) {
          const clean = normalizeBaseSymbol(fromUrl);
          if (clean) sym = clean;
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
      return {
        initialSymbol: sym,
        defaultTab: tab,
        defaultPredictCategory: cat,
        isEmbedded: embedded,
        isDocPipFrame: docPipFrame,
      };
    }, [snapshot.room]);

  const isStandaloneWindow = !isEmbedded && !isDocPipFrame;

  const docPip = useDocumentPip({
    width: PIP_FULL_WIDTH,
    height: PIP_FULL_HEIGHT,
    title: `${snapshot.room?.marketSymbol || initialSymbol} · Calovan Live`,
  });

  const wasDocPipOpenRef = useRef(false);
  useEffect(() => {
    if (!isStandaloneWindow) return;
    if (docPip.isOpen && !wasDocPipOpenRef.current) {
      wasDocPipOpenRef.current = true;
      void (async () => {
        await sendMessage({ type: "SET_DOCUMENT_PIP_OPEN", open: true });
        // Tuck the standalone popup host out of sight while OS-level Document PiP is active
        try {
          const win = await chrome.windows.getCurrent();
          if (win?.id !== undefined) {
            await chrome.windows.update(win.id, { state: "minimized" });
          }
        } catch {}
      })();
    } else if (!docPip.isOpen && wasDocPipOpenRef.current) {
      wasDocPipOpenRef.current = false;
      void (async () => {
        try {
          await sendMessage({ type: "SET_DOCUMENT_PIP_OPEN", open: false, dismissed: true });
        } finally {
          window.close();
        }
      })();
    }
  }, [docPip.isOpen, isStandaloneWindow, sendMessage]);

  const handlePromoteStandaloneToDocPip = useCallback(() => {
    if (!isStandaloneWindow || !docPip.supported) return;
    if (docPip.isOpen) {
      docPip.closePip();
      return;
    }
    void docPip.openPip({
      width: PIP_FULL_WIDTH,
      height: PIP_FULL_HEIGHT,
      title: `${snapshot.room?.marketSymbol || initialSymbol} · Calovan Live`,
    });
  }, [docPip, initialSymbol, isStandaloneWindow, snapshot.room?.marketSymbol]);

  const handleClose = useCallback(() => {
    if (isDocPipFrame) {
      try {
        window.parent.postMessage(
          { source: "calovan-pip-frame", type: "CLOSE_DOCUMENT_PIP" },
          "*",
        );
      } catch {}
    }
    window.close();
  }, [isDocPipFrame]);

  if (isStandaloneWindow && docPip.isOpen && docPip.pipContainer) {
    return (
      <>
        <div
          style={{
            height: "100vh",
            width: "100vw",
            background: "#000000",
            color: "#8B93A1",
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center",
            gap: 10,
            padding: 20,
            textAlign: "center",
            fontSize: 12,
          }}
        >
          <span style={{ color: "#F5F7FA", fontWeight: 600 }}>
            Calovan Live is floating in Picture-in-Picture
          </span>
          <span>Close the floating PiP window when you&apos;re done.</span>
        </div>
        {createPortal(
          <PhoenixPipTerminal
            snapshot={snapshot}
            initialMarketSymbol={initialSymbol}
            defaultTab={defaultTab}
            defaultPredictCategory={defaultPredictCategory}
            onSendMessage={sendMessage}
            onFocusPhoenixTab={(sym) => {
              void sendMessage({ type: "FOCUS_PHOENIX_TAB", symbol: sym });
            }}
            onClose={docPip.closePip}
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
      defaultTab={defaultTab}
      defaultPredictCategory={defaultPredictCategory}
      onSendMessage={sendMessage}
      onFocusPhoenixTab={(sym) => {
        void sendMessage({ type: "FOCUS_PHOENIX_TAB", symbol: sym });
      }}
      onPopOutPip={
        isStandaloneWindow && docPip.supported ? handlePromoteStandaloneToDocPip : undefined
      }
      pipOpen={docPip.isOpen}
      onClose={isEmbedded ? undefined : handleClose}
    />
  );
}

const rootEl = document.getElementById("root");
if (rootEl) {
  createRoot(rootEl).render(<StandalonePipApp />);
}
