import { useMemo } from "react";
import { createRoot } from "react-dom/client";
import { normalizeBaseSymbol } from "../shared/roomReducer";
import type { CalovanMainTab } from "../ui/CalovanAppShell";
import { PhoenixPipTerminal } from "../ui/PhoenixPipTerminal";
import type { PredictViewMode } from "../ui/PredictPanel";
import { useExtensionState } from "../ui/useExtensionState";
import "../styles/calovan.css";

function StandalonePipApp() {
  const { snapshot, sendMessage } = useExtensionState("calovan-standalone-pip");

  const { initialSymbol, defaultTab, defaultPredictCategory } = useMemo(() => {
    let sym = snapshot.room?.marketSymbol || "SOL";
    let tab: CalovanMainTab = snapshot.room ? "room" : "perps";
    let cat: PredictViewMode | undefined;
    try {
      const params = new URLSearchParams(window.location.search);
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
    return { initialSymbol: sym, defaultTab: tab, defaultPredictCategory: cat };
  }, [snapshot.room]);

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
      onClose={() => window.close()}
    />
  );
}

const rootEl = document.getElementById("root");
if (rootEl) {
  createRoot(rootEl).render(<StandalonePipApp />);
}
