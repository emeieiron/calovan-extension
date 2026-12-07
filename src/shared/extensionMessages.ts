import type {
  ChartTimeframe,
  ExtensionStateSnapshot,
  PhoenixCandle,
  RoomReactionKind,
  RoomSocketCommand,
  SyncedChartDrawing,
  UserPreferences,
  VoiceStateSnapshot,
} from "./roomTypes";

export interface OrderPrefillRequest {
  marketId: string;
  isLong: boolean;
  entryPrice?: number;
  targetPrice?: number;
  stopPrice?: number;
  leverage?: number;
}

export interface OrderPrefillResult {
  appliedFields: string[];
  missingFields: string[];
  fallbackCopyText: string;
}

/** Messages sent from UI surfaces (Content Script, Popup, Side Panel, Mic Helper) to Background SW. */
export type UiToBackgroundMessage =
  | { type: "GET_STATE" }
  | {
      type: "START_ROOM";
      marketId: string;
      marketSymbol: string;
      venueId: string;
      timeframe?: ChartTimeframe;
    }
  | { type: "JOIN_ROOM"; rawInvite: string; venueId?: string }
  | { type: "LEAVE_ROOM" }
  | { type: "END_ROOM" }
  | { type: "SEND_ROOM_COMMAND"; command: RoomSocketCommand }
  | { type: "SEND_REACTION"; kind: RoomReactionKind; drawingId?: string }
  | { type: "UPSERT_DRAWING"; drawing: SyncedChartDrawing }
  | { type: "REMOVE_DRAWING"; drawingId: string }
  | { type: "UPDATE_PREFERENCES"; patch: Partial<UserPreferences> }
  | { type: "LINK_WALLET"; walletAddress: string }
  | { type: "TOGGLE_MIC" }
  | { type: "MIC_PERMISSION_GRANTED" }
  | { type: "SWITCH_MARKET_FROM_HOST"; marketId: string; marketSymbol: string }
  | { type: "FOLLOW_HOST_MARKET" }
  | { type: "SET_FOLLOW_PRESENTER"; following: boolean }
  | { type: "OPEN_SIDE_PANEL" }
  | { type: "OPEN_PHOENIX_MARKET"; symbol: string }
  | { type: "APPLY_SETUP_TO_TAB"; prefill: OrderPrefillRequest }
  | { type: "FETCH_CANDLES"; symbol: string; timeframe: ChartTimeframe }
  | { type: "CLEAR_ERROR" };

/** Messages sent from Background SW to Offscreen Document. */
export type BackgroundToOffscreenMessage =
  | {
      type: "OFFSCREEN_CONNECT_ROOM";
      sessionGeneration: number;
      roomBaseUrl: string;
      roomId: string;
      participantId: string;
      participantToken: string;
      marketSymbol: string;
      walletAddress: string;
      sharePosition: boolean;
      hidePositionSize: boolean;
    }
  | { type: "OFFSCREEN_DISCONNECT_ROOM"; sessionGeneration: number }
  | { type: "OFFSCREEN_SEND_COMMAND"; command: RoomSocketCommand }
  | {
      type: "OFFSCREEN_UPDATE_PHOENIX_CONTEXT";
      sessionGeneration: number;
      marketSymbol: string;
      walletAddress: string;
      sharePosition: boolean;
      hidePositionSize: boolean;
    }
  | {
      type: "OFFSCREEN_VOICE_CONNECT";
      sessionGeneration: number;
      authToken: string;
      startMuted: boolean;
    }
  | { type: "OFFSCREEN_VOICE_SET_MUTED"; muted: boolean }
  | { type: "OFFSCREEN_VOICE_DISCONNECT" };

/** Messages sent from Offscreen Document back to Background SW. */
export type OffscreenToBackgroundMessage =
  | { type: "OFFSCREEN_READY" }
  | { type: "OFFSCREEN_ROOM_CONNECTED"; sessionGeneration: number; connected: boolean }
  | {
      type: "OFFSCREEN_ROOM_CLOSED";
      sessionGeneration: number;
      reason: "room_ended" | "kicked" | "unauthorized" | "transient";
    }
  | { type: "OFFSCREEN_ROOM_EVENT"; sessionGeneration: number; event: unknown }
  | { type: "OFFSCREEN_VOICE_STATE"; sessionGeneration: number; voice: VoiceStateSnapshot }
  | { type: "OFFSCREEN_VOICE_NEEDS_MIC_PERMISSION"; sessionGeneration: number }
  | { type: "OFFSCREEN_MARK_PRICES"; sessionGeneration: number; mids: Record<string, number> }
  | { type: "OFFSCREEN_CANDLE_TICK"; symbol: string; timeframe: string; candle: PhoenixCandle };

/** Messages broadcast from Background SW to all UI surfaces & content scripts. */
export type BackgroundToUiMessage =
  | { type: "STATE_SNAPSHOT"; state: ExtensionStateSnapshot }
  | { type: "CANDLE_TICK"; symbol: string; timeframe: string; candle: PhoenixCandle }
  | { type: "NAVIGATE_PHOENIX_MARKET"; symbol: string }
  | { type: "PREFILL_ORDER_FORM"; prefill: OrderPrefillRequest };

export type BackgroundResponse =
  | { ok: true; state?: ExtensionStateSnapshot; candles?: PhoenixCandle[]; prefill?: OrderPrefillResult }
  | { ok: false; error: string };
