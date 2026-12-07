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
  initialMode?: "mini" | "full";
  onRequestModeResize?: (mode: "mini" | "full") => void;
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
 * Unified Liquid Glass PiP container supporting seamless Compact Room Mini-Strip <-> Full Trade resizing.
 */
export const PhoenixPipTerminal: React.FC<PhoenixPipTerminalProps> = ({
  snapshot,
  initialMarketSymbol,
  initialMode = "full",
  onRequestModeResize,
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
      defaultTab="perps"
      initialPipMode={initialMode}
      onRequestPipModeResize={onRequestModeResize}
      onSendMessage={onSendMessage}
      onFocusPhoenixTab={onFocusPhoenixTab}
      onPinOnTop={onPinOnTop}
      onClose={onClose}
    />
  );
};
