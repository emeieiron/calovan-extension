import React from "react";
import type { BackgroundResponse, UiToBackgroundMessage } from "../shared/extensionMessages";
import type { ExtensionStateSnapshot } from "../shared/roomTypes";
import { CalovanAppShell, type CalovanMainTab } from "./CalovanAppShell";
import type { PredictViewMode } from "./PredictPanel";

interface PhoenixPipTerminalProps {
  snapshot: ExtensionStateSnapshot;
  initialMarketSymbol: string;
  defaultTab?: CalovanMainTab;
  defaultPredictCategory?: PredictViewMode;
  onSendMessage: (
    msg: UiToBackgroundMessage,
  ) => Promise<BackgroundResponse | undefined> | Promise<unknown> | void;
  onFocusPhoenixTab: (symbol: string) => void;
  onClose: () => void;
}

/**
 * Unified PiP window shell (`412 × 532`) shared across Document PiP and standalone popup PiP.
 */
export const PhoenixPipTerminal: React.FC<PhoenixPipTerminalProps> = ({
  snapshot,
  initialMarketSymbol,
  defaultTab = "perps",
  defaultPredictCategory,
  onSendMessage,
  onFocusPhoenixTab,
  onClose,
}) => {
  return (
    <CalovanAppShell
      snapshot={snapshot}
      currentMarketSymbol={initialMarketSymbol}
      surface="pip"
      defaultTab={defaultTab}
      defaultPredictCategory={defaultPredictCategory}
      onSendMessage={onSendMessage}
      onFocusPhoenixTab={onFocusPhoenixTab}
      onClose={onClose}
    />
  );
};
