export const DEFAULT_ROOM_BASE_URL = "https://live.mcxross.xyz";

export type ChartTimeframe =
  | "ONE_MINUTE"
  | "FIVE_MINUTES"
  | "FIFTEEN_MINUTES"
  | "THIRTY_MINUTES"
  | "ONE_HOUR"
  | "TWO_HOURS"
  | "FOUR_HOURS"
  | "EIGHT_HOURS"
  | "TWELVE_HOURS"
  | "ONE_DAY"
  | "ONE_WEEK"
  | "ONE_MONTH";

export const TIMEFRAME_LABELS: Record<ChartTimeframe, string> = {
  ONE_MINUTE: "1m",
  FIVE_MINUTES: "5m",
  FIFTEEN_MINUTES: "15m",
  THIRTY_MINUTES: "30m",
  ONE_HOUR: "1h",
  TWO_HOURS: "2h",
  FOUR_HOURS: "4h",
  EIGHT_HOURS: "8h",
  TWELVE_HOURS: "12h",
  ONE_DAY: "1d",
  ONE_WEEK: "1w",
  ONE_MONTH: "1M",
};

export const TIMEFRAME_MS: Record<ChartTimeframe, number> = {
  ONE_MINUTE: 60_000,
  FIVE_MINUTES: 300_000,
  FIFTEEN_MINUTES: 900_000,
  THIRTY_MINUTES: 1_800_000,
  ONE_HOUR: 3_600_000,
  TWO_HOURS: 7_200_000,
  FOUR_HOURS: 14_400_000,
  EIGHT_HOURS: 28_800_000,
  TWELVE_HOURS: 43_200_000,
  ONE_DAY: 86_400_000,
  ONE_WEEK: 604_800_000,
  ONE_MONTH: 2_592_000_000,
};

export const QUICK_TIMEFRAMES: ChartTimeframe[] = [
  "ONE_MINUTE",
  "FIVE_MINUTES",
  "FIFTEEN_MINUTES",
  "ONE_HOUR",
  "FOUR_HOURS",
  "ONE_DAY",
];

export type RoomReactionKind = "watching" | "setup" | "taking" | "fire";

export const ROOM_REACTIONS: ReadonlyArray<{ kind: RoomReactionKind; label: string }> = [
  { kind: "watching", label: "Watching" },
  { kind: "setup", label: "Setup" },
  { kind: "taking", label: "Taking" },
  { kind: "fire", label: "Fire" },
];

export type ChartDrawTool =
  | "POINTER"
  | "TREND_LINE"
  | "POSITION_SETUP"
  | "RECTANGLE"
  | "LEVEL"
  | "FIB_RETRACEMENT"
  | "PRICE_RANGE";

export type RoomVoiceStatus = "IDLE" | "CONNECTING" | "CONNECTED" | "ERROR";

export interface RoomParticipant {
  id: string;
  avatarSeed: number;
  displayName?: string;
  avatarUrl?: string;
  venue?: string;
  role: "owner" | "editor";
}

export interface RoomViewport {
  timeframe: ChartTimeframe;
  rightTimeMs?: number;
  visibleCandles?: number;
  updatedAtMs: number;
}

export interface RoomSettings {
  hostOnlyDraw: boolean;
  locked: boolean;
}

export type SyncedChartDrawing =
  | {
      type: "horizontal_level";
      id: string;
      price: number;
      authorId: string;
      updatedAtMs: number;
      revision: number;
    }
  | {
      type: "trend_line";
      id: string;
      startTimeMs: number;
      startPrice: number;
      endTimeMs: number;
      endPrice: number;
      authorId: string;
      updatedAtMs: number;
      revision: number;
    }
  | {
      type: "position_setup";
      id: string;
      startTimeMs: number;
      endTimeMs: number;
      entryPrice: number;
      targetPrice: number;
      stopPrice: number;
      authorId: string;
      updatedAtMs: number;
      revision: number;
    }
  | {
      type: "rectangle";
      id: string;
      startTimeMs: number;
      startPrice: number;
      endTimeMs: number;
      endPrice: number;
      authorId: string;
      updatedAtMs: number;
      revision: number;
    }
  | {
      type: "fib_retracement";
      id: string;
      startTimeMs: number;
      startPrice: number;
      endTimeMs: number;
      endPrice: number;
      authorId: string;
      updatedAtMs: number;
      revision: number;
    }
  | {
      type: "price_range";
      id: string;
      startTimeMs: number;
      startPrice: number;
      endTimeMs: number;
      endPrice: number;
      authorId: string;
      updatedAtMs: number;
      revision: number;
    };

export interface SyncedRoomPosition {
  id: string;
  participantId: string;
  avatarSeed: number;
  isLong: boolean;
  entryPrice: number;
  leverage: number;
  sizeLabel?: string;
  roePercent?: number;
  isSelf?: boolean;
}

export interface RoomLaserPointer {
  participantId: string;
  avatarSeed: number;
  displayName?: string;
  timeMs: number;
  price: number;
  updatedAtMs: number;
}

export interface RoomTradeCallout {
  id: string;
  participantId: string;
  avatarSeed: number;
  displayName?: string;
  venue?: string;
  action: "opened" | "closed" | "limit";
  isLong: boolean;
  price: number;
  leverage?: number;
  pnlPercent?: number;
  marketSymbol?: string;
  createdAtMs: number;
}

export interface RoomReaction {
  id: string;
  participantId: string;
  avatarSeed: number;
  displayName?: string;
  kind: RoomReactionKind;
  drawingId?: string;
  createdAtMs: number;
}

export interface RoomPriceAlertHit {
  id: string;
  participantId: string;
  avatarSeed: number;
  displayName?: string;
  symbol: string;
  targetPrice: number;
  direction: "above" | "below";
  createdAtMs: number;
}

export interface RoomSnapshotDto {
  roomId: string;
  marketId: string;
  marketSymbol?: string;
  ownerId: string;
  presenterId: string;
  settings: RoomSettings;
  viewport: RoomViewport;
  participants: RoomParticipant[];
  drawings: SyncedChartDrawing[];
  positions: SyncedRoomPosition[];
}

export interface RoomJoinResponseDto {
  roomId: string;
  marketId: string;
  marketSymbol?: string;
  participantId: string;
  participantToken: string;
  role: "owner" | "editor";
  endsAt: number;
  snapshot: RoomSnapshotDto;
}

export interface RoomVoiceTokenDto {
  token: string;
  expiresOn: string;
}

export type RoomSocketCommand =
  | { type: "ping" }
  | { type: "upsert_drawing"; drawing: SyncedChartDrawing }
  | { type: "remove_drawing"; drawingId: string }
  | { type: "clear_drawings" }
  | { type: "sync_position"; position: Omit<SyncedRoomPosition, "isSelf"> | null }
  | { type: "sync_viewport"; viewport: RoomViewport }
  | { type: "set_presenter"; participantId: string }
  | { type: "set_settings"; hostOnlyDraw?: boolean; locked?: boolean }
  | { type: "switch_market"; marketId: string; marketSymbol?: string; timeframe?: ChartTimeframe }
  | { type: "editing_lock"; drawingId: string | null }
  | { type: "update_profile"; displayName?: string | null }
  | { type: "mute_participant"; participantId: string }
  | { type: "kick_participant"; participantId: string }
  | { type: "pointer_move"; timeMs: number | null; price: number | null }
  | {
      type: "trade_callout";
      action: "opened" | "closed" | "limit";
      isLong: boolean;
      price: number;
      leverage?: number;
      pnlPercent?: number;
      marketSymbol?: string;
    }
  | { type: "react"; kind: RoomReactionKind; drawingId?: string }
  | {
      type: "price_alert_hit";
      symbol: string;
      targetPrice: number;
      direction: "above" | "below";
    };

export type RoomSocketEvent =
  | ({ type: "snapshot" } & RoomSnapshotDto)
  | { type: "pong" }
  | { type: "presence"; participants: RoomParticipant[] }
  | { type: "drawing_upserted"; drawing: SyncedChartDrawing }
  | { type: "drawing_removed"; drawingId: string }
  | { type: "drawings_cleared" }
  | { type: "positions_updated"; positions: SyncedRoomPosition[] }
  | { type: "viewport_updated"; presenterId: string; viewport: RoomViewport }
  | { type: "room_meta_updated"; ownerId: string; presenterId: string; settings: RoomSettings }
  | { type: "market_changed"; marketId: string; marketSymbol?: string; viewport: RoomViewport }
  | { type: "editing_lock"; participantId: string; drawingId: string | null }
  | { type: "force_mute"; by: string }
  | {
      type: "pointer_updated";
      participantId: string;
      avatarSeed: number;
      displayName?: string;
      timeMs: number | null;
      price: number | null;
      updatedAtMs: number;
    }
  | { type: "trade_callout"; callout: RoomTradeCallout }
  | { type: "reaction_added"; reaction: RoomReaction }
  | { type: "price_alert_hit"; alert: RoomPriceAlertHit }
  | { type: "room_ended" }
  | { type: "error"; message: string; code?: string; drawingId?: string };

export interface UserPreferences {
  displayName: string;
  walletAddress: string;
  sharePosition: boolean;
  hidePositionSize: boolean;
  autoFollowMarket: boolean;
  autoPipOnClose: boolean;
  autoPipOnTabSwitch: boolean;
  jupiterApiKey: string;
  solanaRpcUrl: string;
  roomBaseUrl: string;
}

export const DEFAULT_PREFERENCES: UserPreferences = {
  displayName: "",
  walletAddress: "",
  sharePosition: true,
  hidePositionSize: true,
  autoFollowMarket: true,
  autoPipOnClose: true,
  autoPipOnTabSwitch: true,
  jupiterApiKey: "",
  solanaRpcUrl: "",
  roomBaseUrl: DEFAULT_ROOM_BASE_URL,
};

export type PipWalletUnlockMethod = "passkey_prf" | "passkey_assertion" | "passphrase";

export interface PipWalletStatusSnapshot {
  configured: boolean;
  unlocked: boolean;
  unlockMethod: PipWalletUnlockMethod | null;
  publicKey: string | null;
  solBalance: number | null;
  usdcBalance: number | null;
  phoenixOwnerWallet: string | null;
  phoenixTraderExists: boolean | null;
  phoenixPositionAuthority: string | null;
  phoenixDelegated: boolean;
  lastCheckedAtMs: number | null;
  checkError: string | null;
}

export const DEFAULT_PIP_WALLET_STATUS: PipWalletStatusSnapshot = {
  configured: false,
  unlocked: false,
  unlockMethod: null,
  publicKey: null,
  solBalance: null,
  usdcBalance: null,
  phoenixOwnerWallet: null,
  phoenixTraderExists: null,
  phoenixPositionAuthority: null,
  phoenixDelegated: false,
  lastCheckedAtMs: null,
  checkError: null,
};

export interface VoiceStateSnapshot {
  status: RoomVoiceStatus;
  micMuted: boolean;
  error: string | null;
  activeSpeakerId: string | null;
  unmutedParticipantIds: string[];
}

export interface PhoenixCandle {
  openTimeMs: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface ActiveRoomState {
  roomId: string;
  marketId: string;
  marketSymbol: string;
  participantId: string;
  participantToken: string;
  ownerId: string;
  presenterId: string;
  isHost: boolean;
  connected: boolean;
  hostOnlyDraw: boolean;
  locked: boolean;
  followingPresenter: boolean;
  viewport: RoomViewport;
  participants: RoomParticipant[];
  drawings: SyncedChartDrawing[];
  positions: SyncedRoomPosition[];
  editingLocks: Record<string, string>;
  laserPointers: Record<string, RoomLaserPointer>;
  tradeCallouts: RoomTradeCallout[];
  activeCalloutBanner: RoomTradeCallout | null;
  activeAlertBanner: RoomPriceAlertHit | null;
  reactions: RoomReaction[];
  notice: string | null;
  endsAt: number;
}

export interface ExtensionStateSnapshot {
  stateVersion: number;
  sessionGeneration: number;
  room: ActiveRoomState | null;
  busy: boolean;
  error: string | null;
  voice: VoiceStateSnapshot;
  preferences: UserPreferences;
  pipWallet: PipWalletStatusSnapshot;
  markPrices: Record<string, number>;
  lastPrefillNotice: string | null;
}
