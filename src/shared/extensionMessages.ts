import type { CachedAssetCatalog } from "./assetCatalog";
import type {
  Jupiter5mRound,
  JupiterEventCategory,
  JupiterOpenPosition,
  JupiterOrderQuote,
  JupiterPredictionEvent,
  JupiterProfileSummary,
  JupiterTradingStatus,
} from "../venues/jupiter/jupiterPredictionApi";
import type {
  ChartTimeframe,
  ExtensionStateSnapshot,
  PipWalletStatusSnapshot,
  PipWalletUnlockMethod,
  RoomReactionKind,
  RoomSocketCommand,
  SyncedChartDrawing,
  UserPreferences,
  VoiceStateSnapshot,
} from "./roomTypes";

export interface OrderPrefillRequest {
  marketId: string;
  isLong: boolean;
  orderType?: "market" | "limit";
  entryPrice?: number;
  size?: string;
  targetPrice?: number;
  stopPrice?: number;
  leverage?: number;
  autoSubmit?: boolean;
  focusTab?: boolean;
}

export interface OrderPrefillResult {
  appliedFields: string[];
  missingFields: string[];
  fallbackCopyText: string;
  submitted?: boolean;
  submitNote?: string;
}

export interface PhoenixPipOrderRequest {
  symbol: string;
  isLong: boolean;
  orderType: "market" | "limit";
  sizeBase: string;
  limitPriceUsd?: number;
  markPriceUsd?: number;
  takeProfitPrice?: number;
  stopLossPrice?: number;
  slippageBps?: number;
}

export interface PhoenixOrderExecutionResult {
  status: "submitted" | "needs_wallet" | "needs_trader_account" | "staged_fallback";
  route: "option2_local" | "option1_wallet" | "dom_stage";
  signature?: string | null;
  message: string;
  routeReason?: string;
}

export interface PendingCompanionSignRequest {
  requestId: string;
  mode: "sign_tx" | "connect_only";
  venue: "phoenix" | "jupiter" | "calovan";
  title: string;
  summary: string;
  transactionBase64?: string;
  sendDirectly?: boolean;
  expectedWallet?: string;
  createdAtMs: number;
}

export interface PasskeyEnrollPayload {
  mode: "passkey_prf" | "passkey_assertion";
  credentialIdB64: string;
  rpId: string | null;
  prfSaltB64?: string;
  prfSecretB64?: string;
  publicKeySpkiB64?: string;
  publicKeyAlg?: number;
}

export interface PasskeyUnlockPayload {
  challengeB64: string;
  credentialIdB64: string;
  authenticatorDataB64: string;
  clientDataJSONB64: string;
  signatureB64: string;
  prfSecretB64?: string;
}

export interface PasskeyPrepareChallenge {
  challengeB64: string;
  credentialIdB64: string;
  rpId: string | null;
  prfSaltB64: string | null;
  unlockMethod: PipWalletUnlockMethod;
}

export type PasskeyAuthAction = "create" | "import" | "unlock" | "export";

export interface PendingPasskeyAuthRequest {
  requestId: string;
  action: PasskeyAuthAction;
  secretKeyRaw?: string;
  walletLabel?: string;
  createdAtMs: number;
}

/** Messages sent from UI surfaces (Content Script, Popup, Side Panel, Mic Helper, Companion Signer) to Background SW. */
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
  | { type: "FOCUS_PHOENIX_TAB"; symbol?: string }
  | { type: "OPEN_STANDALONE_PIP"; symbol?: string }
  | { type: "SET_DOCUMENT_PIP_OPEN"; open: boolean; dismissed?: boolean }
  | { type: "DISMISS_FLOATING_OVERLAY" }
  | { type: "APPLY_SETUP_TO_TAB"; prefill: OrderPrefillRequest }
  | { type: "PHOENIX_FETCH_COLLATERAL" }
  | { type: "FETCH_WALLET_BALANCES"; walletAddress?: string }
  | { type: "PHOENIX_EXECUTE_PIP_ORDER"; order: PhoenixPipOrderRequest }
  | { type: "PHOENIX_AUTHORIZE_DELEGATE"; revoke?: boolean }
  | { type: "CONNECT_WALLET_VIA_SIGNER" }
  | {
      type: "PIP_WALLET_CREATE_OR_IMPORT_PASSKEY";
      passkey: PasskeyEnrollPayload;
      secretKeyRaw?: string;
    }
  | { type: "PIP_WALLET_PASSKEY_PREPARE" }
  | { type: "PIP_WALLET_UNLOCK"; passphrase: string }
  | { type: "PIP_WALLET_UNLOCK_PASSKEY"; proof: PasskeyUnlockPayload }
  | { type: "PIP_WALLET_LOCK" }
  | { type: "PIP_WALLET_WIPE" }
  | { type: "PIP_WALLET_EXPORT"; passphrase: string }
  | { type: "PIP_WALLET_EXPORT_PASSKEY"; proof: PasskeyUnlockPayload }
  | { type: "PIP_WALLET_REFRESH_STATUS" }
  | {
      type: "OPEN_PASSKEY_AUTH";
      action: PasskeyAuthAction;
      secretKeyRaw?: string;
      walletLabel?: string;
    }
  | { type: "PASSKEY_AUTH_GET_PENDING"; requestId: string }
  | { type: "SIGNER_GET_PENDING"; requestId: string }
  | {
      type: "SIGNER_COMPLETE";
      requestId: string;
      walletAddress?: string;
      signedTransactionBase64?: string;
      signature?: string;
      error?: string;
    }
  | { type: "JUPITER_FETCH_5M_ROUNDS" }
  | { type: "JUPITER_FETCH_EVENTS"; category: JupiterEventCategory; query?: string }
  | { type: "JUPITER_QUOTE_5M_ORDER"; marketId: string; depositUsd: number; isYes?: boolean }
  | {
      type: "JUPITER_PLACE_5M_BET";
      marketId: string;
      symbol: string;
      isUp: boolean;
      isYes?: boolean;
      depositUsd: number;
      jupiterUrl?: string;
      outcomeLabel?: string;
    }
  | { type: "JUPITER_FETCH_POSITIONS"; ownerPubkey?: string }
  | { type: "JUPITER_FETCH_TRADING_STATUS" }
  | { type: "JUPITER_FETCH_PROFILE"; ownerPubkey?: string }
  | {
      type: "JUPITER_CLAIM_POSITION";
      positionPubkey: string;
      ownerPubkey?: string;
      payoutUsd?: number;
    }
  | {
      type: "JUPITER_TOPUP_SESSION_WALLET";
      usdcAmount: number;
      includeSolGas: boolean;
      solGasAmount?: number;
    }
  | {
      type: "JUPITER_WITHDRAW_SESSION_WALLET";
      usdcAmount: number;
      sweepSol?: boolean;
      keepSolGasReserve?: boolean;
    }
  | { type: "FETCH_ASSET_CATALOG"; force?: boolean }
  | { type: "FETCH_ASSET_ICON_DATA_URL"; url: string }
  | { type: "CLEAR_ERROR" }
  | { type: "CLEAR_VOICE_ERROR" };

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
  | { type: "OFFSCREEN_VOICE_SET_MUTED"; muted: boolean };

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
  | {
      type: "OFFSCREEN_VOICE_STATE";
      sessionGeneration: number;
      voice: VoiceStateSnapshot;
      voiceSeq?: number;
    }
  | { type: "OFFSCREEN_VOICE_NEEDS_MIC_PERMISSION"; sessionGeneration: number }
  | { type: "OFFSCREEN_MARK_PRICES"; sessionGeneration: number; mids: Record<string, number> };

export interface OffscreenCommandResponse {
  ok: boolean;
  voice?: VoiceStateSnapshot;
  voiceSeq?: number;
}

/** Messages broadcast from Background SW to all UI surfaces & content scripts. */
export type BackgroundToUiMessage =
  | { type: "STATE_SNAPSHOT"; state: ExtensionStateSnapshot }
  | { type: "PREFILL_ORDER_FORM"; prefill: OrderPrefillRequest }
  | {
      type: "SIGN_JUPITER_TX";
      transactionBase64: string;
      sendDirectly: boolean;
    }
  | { type: "READ_WALLET_FROM_TAB" }
  | {
      type: "SHOW_FLOATING_OVERLAY";
      symbol: string;
      roomId: string;
      defaultTab?: "perps" | "predict" | "room";
    }
  | { type: "HIDE_FLOATING_OVERLAY" }
  | { type: "CLOSE_DOCUMENT_PIP" };

export interface JupiterBetSubmissionResult {
  signature?: string | null;
  quote: JupiterOrderQuote;
  status: "submitted" | "needs_wallet" | "quoted_only";
  route?: "option2_local" | "option1_wallet";
  routeReason?: string;
  message: string;
  jupiterUrl?: string;
}

export interface JupiterClaimSubmissionResult {
  signature: string | null;
  positionPubkey: string;
  route: "option2_local" | "option1_wallet";
  payoutUsd: number | null;
  message: string;
}

export interface JupiterSessionTransferResult {
  direction: "topup" | "withdraw";
  signature: string;
  usdcAmount: number;
  solAmount: number;
  message: string;
}

export type BackgroundResponse =
  | {
      ok: true;
      state?: ExtensionStateSnapshot;
      prefill?: OrderPrefillResult;
      phoenixCollateral?: {
        freeCollateralUsd: number | null;
        effectiveCollateralUsd: number | null;
      };
      walletBalances?: { walletAddress: string; solBalance: number; usdcBalance: number };
      phoenixExecution?: PhoenixOrderExecutionResult;
      pipWallet?: PipWalletStatusSnapshot;
      passkeyChallenge?: PasskeyPrepareChallenge;
      pendingPasskeyAuth?: PendingPasskeyAuthRequest | null;
      exportedSecret?: { publicKey: string; secretKeyBase58: string };
      walletAddress?: string | null;
      delegationResult?: {
        signature: string;
        delegated: boolean;
        delegatePubkey: string;
        message: string;
      };
      pendingSignRequest?: PendingCompanionSignRequest | null;
      jupiterRounds?: Jupiter5mRound[];
      jupiterEvents?: JupiterPredictionEvent[];
      jupiterQuote?: JupiterOrderQuote;
      jupiterBet?: JupiterBetSubmissionResult;
      jupiterPositions?: JupiterOpenPosition[];
      jupiterTradingStatus?: JupiterTradingStatus;
      jupiterProfile?: JupiterProfileSummary | null;
      jupiterClaim?: JupiterClaimSubmissionResult;
      jupiterTransfer?: JupiterSessionTransferResult;
      assetCatalog?: CachedAssetCatalog;
      iconDataUrl?: string | null;
    }
  | { ok: false; error: string; state?: ExtensionStateSnapshot };
