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
  onPopOutPip?: () => void;
  pipOpen?: boolean;
  onClose?: () => void;
}

/**
 * Unified PiP window shell (`412 × 532`) shared across Document PiP, embedded floating overlay, and standalone PiP.
 */
export const PhoenixPipTerminal: React.FC<PhoenixPipTerminalProps> = ({
  snapshot,
  initialMarketSymbol,
  defaultTab = "perps",
  defaultPredictCategory,
  onSendMessage,
  onFocusPhoenixTab,
  onPopOutPip,
  pipOpen,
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
      onPopOutPip={onPopOutPip}
      pipOpen={pipOpen}
      onClose={onClose}
    />
  );
};
