import React from "react";
import type {
  BackgroundResponse,
  OrderPrefillRequest,
  OrderPrefillResult,
  UiToBackgroundMessage,
} from "../shared/extensionMessages";
import type { ExtensionStateSnapshot } from "../shared/roomTypes";
import { CalovanAppShell } from "./CalovanAppShell";

interface PhoenixPipTerminalProps {
  snapshot: ExtensionStateSnapshot;
  initialMarketSymbol: string;
  pipWindow?: Window | null;
  onSendMessage: (
    msg: UiToBackgroundMessage,
  ) => Promise<BackgroundResponse | undefined> | Promise<unknown> | void;
  onExecuteOrder?: (
    request: OrderPrefillRequest,
  ) => Promise<OrderPrefillResult | undefined>;
  onFocusPhoenixTab: (symbol: string) => void;
  onPinOnTop?: () => void;
  onClose: () => void;
}

/**
 * Idea 1 ("Calovan Mobile 1:1") PiP container:
 * Replaces the old 3-tab redundant terminal with the single unified Liquid Glass
 * Intent + Room shell so PiP, Popup, and Side Panel share one effortless flow.
 */
export const PhoenixPipTerminal: React.FC<PhoenixPipTerminalProps> = ({
  snapshot,
  initialMarketSymbol,
  onSendMessage,
  onFocusPhoenixTab,
  onPinOnTop,
  onClose,
}) => {
  return (
    <CalovanAppShell
      snapshot={snapshot}
      currentMarketSymbol={initialMarketSymbol}
      surface="pip"
      defaultTab="trade"
      onSendMessage={onSendMessage}
      onFocusPhoenixTab={onFocusPhoenixTab}
      onPinOnTop={onPinOnTop}
      onClose={onClose}
    />
  );
};
