import {
  formatSignedPercent,
  roomParticipantDisplayLabel,
} from "../shared/identicon";
import { computePositionRoePercent, normalizeBaseSymbol } from "../shared/roomReducer";
import type {
  RoomLaserPointer,
  RoomParticipant,
  RoomViewport,
  SyncedChartDrawing,
  SyncedRoomPosition,
} from "../shared/roomTypes";
import {
  calovanDrawingToTvSpec,
  calovanTimeframeToTvResolution,
  computeResponsiveVisibleRange,
  drawingGeometrySignature,
  shouldSyncVisibleRange,
  tvResolutionDurationSec,
  tvResolutionToCalovanTimeframe,
  tvShapeToCalovanDrawing,
  visibleRangeToRoomViewport,
  type TvPoint,
  type TvRiskRewardPrices,
} from "./tradingViewMapper";

const BRIDGE_SOURCE = "calovan-page-bridge";
const POINTER_CANVAS_ID = "calovan-tv-pointer-layer";
const POINTER_TTL_MS = 4_000;

export interface BridgeRoomProjection {
  roomId: string;
  marketSymbol: string;
  participantId: string;
  presenterId: string;
  isHost: boolean;
  hostOnlyDraw: boolean;
  followingPresenter: boolean;
  viewport: RoomViewport;
  participants: RoomParticipant[];
  drawings: SyncedChartDrawing[];
  positions: SyncedRoomPosition[];
  laserPointers: Record<string, RoomLaserPointer>;
}

export interface TvSyncStatePayload {
  pageMarketSymbol: string;
  room: BridgeRoomProjection | null;
  markPrice: number;
  laserEnabled: boolean;
}

export type TvQuickToolAction =
  | { action: "drop_long" }
  | { action: "drop_short" }
  | { action: "drop_level" }
  | { action: "select_tool"; tvTool: string };

interface TvShapeApi {
  getPoints(): TvPoint[];
  setPoints(points: TvPoint[]): void;
  getProperties(): Record<string, unknown>;
  setProperties(props: Record<string, unknown>): void;
  setUserEditEnabled?(enabled: boolean): void;
  setSelectionEnabled?(enabled: boolean): void;
}

interface TvPositionLineAdapter {
  setPrice?(price: number): TvPositionLineAdapter;
  setText?(text: string): TvPositionLineAdapter;
  setQuantity?(qty: string): TvPositionLineAdapter;
  setLineColor?(color: string): TvPositionLineAdapter;
  setLineStyle?(style: number): TvPositionLineAdapter;
  setLineWidth?(width: number): TvPositionLineAdapter;
  setLineLength?(length: number): TvPositionLineAdapter;
  setBodyBackgroundColor?(color: string): TvPositionLineAdapter;
  setBodyBorderColor?(color: string): TvPositionLineAdapter;
  setBodyTextColor?(color: string): TvPositionLineAdapter;
  setQuantityBackgroundColor?(color: string): TvPositionLineAdapter;
  setQuantityBorderColor?(color: string): TvPositionLineAdapter;
  setQuantityTextColor?(color: string): TvPositionLineAdapter;
  remove?(): void;
}

interface TvSubscription {
  subscribe(obj: unknown, cb: (...args: any[]) => void, singleshot?: boolean): void;
  unsubscribe?(obj: unknown, cb: (...args: any[]) => void): void;
  unsubscribeAll?(obj: unknown): void;
}

interface TvChartWidgetApi {
  symbol?(): string;
  symbolExt?(): { pricescale?: number; minmov?: number } | null;
  resolution?(): string;
  setResolution?(resolution: string, cb?: () => void): Promise<unknown> | void;
  dataReady?(cb?: () => void): boolean;
  getVisibleRange?(): { from: number; to: number };
  setVisibleRange?(range: { from: number; to: number }): Promise<unknown> | void;
  getAllShapes?(): Array<{ id: string; name: string }>;
  getShapeById?(id: string): TvShapeApi;
  createShape?(point: TvPoint, options: Record<string, unknown>): Promise<string | null>;
  createMultipointShape?(
    points: TvPoint[],
    options: Record<string, unknown>,
  ): Promise<string | null>;
  removeEntity?(id: string, options?: { disableUndo?: boolean }): void;
  createPositionLine?(): Promise<TvPositionLineAdapter> | TvPositionLineAdapter;
  onIntervalChanged?(): TvSubscription;
  onVisibleRangeChanged?(): TvSubscription;
  onSymbolChanged?(): TvSubscription;
  onDataLoaded?(): TvSubscription;
  crossHairMoved?(): TvSubscription;
}

interface TvApi {
  activeChart(): TvChartWidgetApi;
  subscribe?(event: string, cb: (entityId: string, eventType: string) => void): void;
  unsubscribe?(event: string, cb: (entityId: string, eventType: string) => void): void;
  selectLineTool?(tool: string): void;
}

interface TvInternalChartModel {
  getLineToolById?(id: string): {
    toolname?: string;
    properties?(): {
      childs?(): Record<string, { value?(): unknown } | undefined>;
    };
  } | null;
  mainSeries?(): {
    priceScale?(): {
      priceToCoordinate?(price: number, firstValue: number): number | null;
    } | null;
    firstValue?(): number | null;
    bars?(): { last?(): { value?: number[] } | null };
  } | null;
  paneForSource?(source: unknown): unknown;
  timeScale?(): {
    isEmpty?(): boolean;
    points?(): {
      closestIndexLeft?(time: number): number | null;
      valueAt?(idx: number): number | null;
      range?(): { value?(): { firstIndex: number; lastIndex: number } | null } | null;
    } | null;
    indexToCoordinate?(idx: number): number | null;
  } | null;
}

interface TvInternalChartWidget {
  model?(): { model?(): TvInternalChartModel } & TvInternalChartModel;
  offsetInDocument?(pane: unknown): { left: number; top: number } | null;
}

interface TvIframeWindow extends Window {
  tradingViewApi?: TvApi;
  doWhenApiIsReady?: (cb: () => void) => void;
  chartWidget?: TvInternalChartWidget;
  chartWidgetCollection?: {
    activeChartWidget?: { value?(): TvInternalChartWidget | null };
  };
}

interface TrackedDrawing {
  tvId: string;
  type: SyncedChartDrawing["type"];
  revision: number;
  signature: string;
}

interface TrackedPositionLine {
  adapter: TvPositionLineAdapter;
  signature: string;
}

function postToContent(payload: Record<string, unknown>): void {
  window.postMessage({ source: BRIDGE_SOURCE, ...payload }, "*");
}

export class PhoenixTradingViewBridge {
  private iframe: HTMLIFrameElement | null = null;
  private tvWin: TvIframeWindow | null = null;
  private tvApi: TvApi | null = null;
  private chart: TvChartWidgetApi | null = null;
  private attached = false;

  private state: TvSyncStatePayload = {
    pageMarketSymbol: "",
    room: null,
    markPrice: 0,
    laserEnabled: false,
  };

  private roomToTv = new Map<string, TrackedDrawing>();
  private tvToRoom = new Map<string, string>();
  private suppressedTvUntil = new Map<string, number>();
  private pendingEditTimers = new Map<string, number>();
  private positionLines = new Map<string, TrackedPositionLine>();

  private applyingRemoteDepth = 0;
  private suppressIntervalUntil = 0;
  private suppressViewportUntil = 0;
  private viewportEmitTimer: number | null = null;
  private resizeReconcileTimer: number | null = null;
  private lastViewportEmitSig = "";
  private reconcileQueue: Promise<void> = Promise.resolve();
  private reconcilePending = false;
  private waitingForDataReady = false;

  private pointerCanvas: HTMLCanvasElement | null = null;
  private chartResizeObserver: ResizeObserver | null = null;
  private pointerRafId: number | null = null;
  private altHeld = false;
  private lastPointerEmitMs = 0;
  private pointerWasSent = false;

  private mutationObserver: MutationObserver | null = null;
  private pollTimer: number | null = null;
  private lastBroadcastConnected: boolean | null = null;
  private lastBroadcastSymbol: string | null = null;

  private readonly subOwner = {};

  private readonly onDrawingEvent = (tvId: string, eventType: string) => {
    this.handleLocalDrawingEvent(tvId, eventType);
  };

  private readonly onCrosshairMoved = (params: { time?: number; price?: number }) => {
    this.handleLocalCrosshair(params);
  };

  private readonly onIntervalChanged = (newInterval: string) => {
    this.handleLocalIntervalChanged(newInterval);
  };

  private readonly onVisibleRangeChanged = () => {
    this.handleLocalVisibleRangeChanged();
  };

  private readonly onIframeResize = () => {
    this.handleChartResized();
  };

  private readonly onSymbolChanged = () => {
    this.emitStatus();
    this.scheduleReconcile();
  };

  private readonly onIframeMouseLeave = () => {
    this.clearLocalPointer();
  };

  private readonly onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Alt") this.altHeld = true;
  };

  private readonly onKeyUp = (e: KeyboardEvent) => {
    if (e.key === "Alt") {
      this.altHeld = false;
      if (!this.state.laserEnabled) this.clearLocalPointer();
    }
  };

  start(): void {
    if (this.pollTimer !== null) return;
    window.addEventListener("keydown", this.onKeyDown);
    window.addEventListener("keyup", this.onKeyUp);

    this.mutationObserver = new MutationObserver(() => {
      this.ensureAttached();
    });
    if (document.documentElement) {
      this.mutationObserver.observe(document.documentElement, { childList: true, subtree: true });
    }

    this.pollTimer = window.setInterval(() => {
      this.ensureAttached();
      this.cleanupExpiredSuppression();
    }, 900);

    this.ensureAttached();
  }

  destroy(): void {
    if (this.pollTimer !== null) {
      window.clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    this.mutationObserver?.disconnect();
    this.mutationObserver = null;
    window.removeEventListener("keydown", this.onKeyDown);
    window.removeEventListener("keyup", this.onKeyUp);
    this.detach();
  }

  handleSyncState(next: TvSyncStatePayload): void {
    const prevLaser = this.state.laserEnabled;
    this.state = next;

    if (prevLaser && !next.laserEnabled && !this.altHeld) {
      this.clearLocalPointer();
    }

    this.ensureAttached();
    this.scheduleReconcile();
    this.ensurePointerAnimationLoop();
  }

  async handleQuickTool(cmd: TvQuickToolAction): Promise<void> {
    if (!this.attached || !this.chart || !this.tvApi) return;
    if (cmd.action === "select_tool") {
      try {
        this.tvApi.selectLineTool?.(cmd.tvTool);
      } catch {
        // Ignore if TradingView build omits selectLineTool
      }
      return;
    }

    const room = this.state.room;
    if (!room) return;
    if (room.hostOnlyDraw && !room.isHost) return;
    if (!this.isMarketMatchingRoom()) return;
    if (this.chart.dataReady && !this.chart.dataReady()) return;

    const price = this.getReferencePrice();
    if (!price || !Number.isFinite(price)) return;

    const range = this.getVisibleTimeRangeSec();
    const spanSec = Math.max(300, Math.round((range.to - range.from) * 0.24));
    const startSec = Math.round(range.from + (range.to - range.from) * 0.45);
    const endSec = startSec + spanSec;
    const nowMs = Date.now();
    const id = `tv-${nowMs.toString(36)}-${Math.random().toString(16).slice(2, 6)}`;

    let drawing: SyncedChartDrawing;
    if (cmd.action === "drop_level") {
      drawing = {
        type: "horizontal_level",
        id,
        price,
        authorId: room.participantId,
        updatedAtMs: nowMs,
        revision: 1,
      };
    } else if (cmd.action === "drop_long") {
      drawing = {
        type: "position_setup",
        id,
        startTimeMs: startSec * 1000,
        endTimeMs: endSec * 1000,
        entryPrice: price,
        targetPrice: price * 1.03,
        stopPrice: price * 0.985,
        authorId: room.participantId,
        updatedAtMs: nowMs,
        revision: 1,
      };
    } else {
      drawing = {
        type: "position_setup",
        id,
        startTimeMs: startSec * 1000,
        endTimeMs: endSec * 1000,
        entryPrice: price,
        targetPrice: price * 0.97,
        stopPrice: price * 1.015,
        authorId: room.participantId,
        updatedAtMs: nowMs,
        revision: 1,
      };
    }

    // Create immediately on TradingView and broadcast to room
    await this.createShapeForRoomDrawing(drawing, true);
    postToContent({ type: "TV_DRAWING_UPSERT", drawing });
  }

  private findTradingViewIframe(): HTMLIFrameElement | null {
    const candidates = Array.from(
      document.querySelectorAll<HTMLIFrameElement>(
        'iframe[id^="tradingview_"], iframe[id*="tradingview"], iframe[title*="Financial Chart"]',
      ),
    );
    for (const el of candidates) {
      if (!el.isConnected) continue;
      try {
        const win = el.contentWindow as TvIframeWindow | null;
        if (win && win.document) return el;
      } catch {
        // Cross-origin iframe; skip
      }
    }
    return null;
  }

  private ensureAttached(): void {
    const found = this.findTradingViewIframe();
    if (!found) {
      if (this.attached || this.iframe) {
        this.detach();
      }
      return;
    }

    if (this.iframe && this.iframe !== found) {
      this.detach();
    }

    this.iframe = found;
    let win: TvIframeWindow | null = null;
    try {
      win = found.contentWindow as TvIframeWindow | null;
    } catch {
      return;
    }
    if (!win) return;
    this.tvWin = win;

    if (this.attached && this.tvApi && this.chart) {
      this.emitStatus();
      return;
    }

    if (win.tradingViewApi) {
      this.attachToApi(win, win.tradingViewApi);
    } else if (typeof win.doWhenApiIsReady === "function") {
      const targetIframe = found;
      win.doWhenApiIsReady(() => {
        if (this.iframe !== targetIframe || this.attached) return;
        if (win?.tradingViewApi) {
          this.attachToApi(win, win.tradingViewApi);
        }
      });
    }
  }

  private attachToApi(win: TvIframeWindow, api: TvApi): void {
    let activeChart: TvChartWidgetApi | null = null;
    try {
      activeChart = api.activeChart();
    } catch {
      return;
    }
    if (!activeChart) return;

    this.tvApi = api;
    this.chart = activeChart;
    this.attached = true;

    try {
      api.subscribe?.("drawing_event", this.onDrawingEvent);
    } catch {}

    try {
      activeChart.crossHairMoved?.().subscribe(this.subOwner, this.onCrosshairMoved);
    } catch {}

    try {
      activeChart.onIntervalChanged?.().subscribe(this.subOwner, this.onIntervalChanged);
    } catch {}

    try {
      activeChart.onVisibleRangeChanged?.().subscribe(this.subOwner, this.onVisibleRangeChanged);
    } catch {}

    try {
      activeChart.onSymbolChanged?.().subscribe(this.subOwner, this.onSymbolChanged);
    } catch {}

    try {
      activeChart.onDataLoaded?.().subscribe(this.subOwner, () => {
        this.scheduleReconcile();
      });
    } catch {}

    try {
      win.document?.addEventListener("mouseleave", this.onIframeMouseLeave);
      win.addEventListener("keydown", this.onKeyDown);
      win.addEventListener("keyup", this.onKeyUp);
      win.addEventListener("resize", this.onIframeResize);
    } catch {}

    this.mountPointerCanvas(win);
    this.emitStatus();
    this.scheduleReconcile();
    this.ensurePointerAnimationLoop();
  }

  private detach(): void {
    this.stopPointerAnimationLoop();
    if (this.viewportEmitTimer !== null) {
      window.clearTimeout(this.viewportEmitTimer);
      this.viewportEmitTimer = null;
    }
    if (this.resizeReconcileTimer !== null) {
      window.clearTimeout(this.resizeReconcileTimer);
      this.resizeReconcileTimer = null;
    }
    this.chartResizeObserver?.disconnect();
    this.chartResizeObserver = null;
    for (const timer of this.pendingEditTimers.values()) {
      window.clearTimeout(timer);
    }
    this.pendingEditTimers.clear();

    try {
      this.tvApi?.unsubscribe?.("drawing_event", this.onDrawingEvent);
    } catch {}
    try {
      this.chart?.crossHairMoved?.().unsubscribeAll?.(this.subOwner);
    } catch {}
    try {
      this.chart?.onIntervalChanged?.().unsubscribeAll?.(this.subOwner);
    } catch {}
    try {
      this.chart?.onVisibleRangeChanged?.().unsubscribeAll?.(this.subOwner);
    } catch {}
    try {
      this.chart?.onSymbolChanged?.().unsubscribeAll?.(this.subOwner);
    } catch {}
    try {
      this.chart?.onDataLoaded?.().unsubscribeAll?.(this.subOwner);
    } catch {}
    try {
      this.tvWin?.document?.removeEventListener("mouseleave", this.onIframeMouseLeave);
      this.tvWin?.removeEventListener("keydown", this.onKeyDown);
      this.tvWin?.removeEventListener("keyup", this.onKeyUp);
      this.tvWin?.removeEventListener("resize", this.onIframeResize);
    } catch {}

    try {
      this.pointerCanvas?.remove();
    } catch {}

    this.pointerCanvas = null;
    this.iframe = null;
    this.tvWin = null;
    this.tvApi = null;
    this.chart = null;
    this.attached = false;
    this.waitingForDataReady = false;
    this.roomToTv.clear();
    this.tvToRoom.clear();
    this.positionLines.clear();
    this.suppressedTvUntil.clear();
    this.emitStatus();
  }

  broadcastStatus(): void {
    this.emitStatus(true);
  }

  private emitStatus(force = false): void {
    const chartSymbol = this.getChartSymbol();
    const resolution = this.getChartResolution();
    if (
      !force &&
      this.lastBroadcastConnected === this.attached &&
      this.lastBroadcastSymbol === chartSymbol
    ) {
      return;
    }
    this.lastBroadcastConnected = this.attached;
    this.lastBroadcastSymbol = chartSymbol;
    postToContent({
      type: "TV_BRIDGE_STATUS",
      connected: this.attached,
      chartSymbol,
      resolution,
    });
  }

  private getChartSymbol(): string | null {
    try {
      const raw = this.chart?.symbol?.();
      if (raw) return normalizeBaseSymbol(raw) || raw;
    } catch {}
    return this.state.pageMarketSymbol ? normalizeBaseSymbol(this.state.pageMarketSymbol) : null;
  }

  private getChartResolution(): string | null {
    try {
      return this.chart?.resolution?.() ?? null;
    } catch {
      return null;
    }
  }

  private getTickSize(): number {
    try {
      const ext = this.chart?.symbolExt?.();
      if (ext?.pricescale && ext.pricescale > 0) {
        const minmov = ext.minmov && ext.minmov > 0 ? ext.minmov : 1;
        return minmov / ext.pricescale;
      }
    } catch {}
    const ref = this.getReferencePrice();
    if (ref >= 1000) return 0.1;
    if (ref >= 1) return 0.01;
    return 0.0001;
  }

  private getInternalChartWidget(): TvInternalChartWidget | null {
    if (!this.tvWin) return null;
    try {
      return (
        this.tvWin.chartWidgetCollection?.activeChartWidget?.value?.() ??
        this.tvWin.chartWidget ??
        null
      );
    } catch {
      return null;
    }
  }

  private getInternalModel(): TvInternalChartModel | null {
    const cw = this.getInternalChartWidget();
    if (!cw?.model) return null;
    try {
      const m = cw.model();
      return m?.model ? m.model() : m;
    } catch {
      return null;
    }
  }

  private getReferencePrice(): number {
    if (this.state.markPrice > 0) return this.state.markPrice;
    try {
      const last = this.getInternalModel()?.mainSeries?.()?.bars?.()?.last?.();
      const close = last?.value?.[4];
      if (typeof close === "number" && Number.isFinite(close) && close > 0) return close;
    } catch {}
    return 0;
  }

  private getVisibleTimeRangeSec(): { from: number; to: number } {
    try {
      const r = this.chart?.getVisibleRange?.();
      if (r && Number.isFinite(r.from) && Number.isFinite(r.to) && r.to > r.from) {
        return r;
      }
    } catch {}
    const now = Math.floor(Date.now() / 1000);
    return { from: now - 3600 * 6, to: now };
  }

  private isMarketMatchingRoom(): boolean {
    const room = this.state.room;
    if (!room) return false;
    const roomSym = normalizeBaseSymbol(room.marketSymbol);
    const chartSym = this.getChartSymbol();
    const pageSym = normalizeBaseSymbol(this.state.pageMarketSymbol);
    if (chartSym && roomSym) return chartSym === roomSym;
    if (pageSym && roomSym) return pageSym === roomSym;
    return true;
  }

  private isSuppressed(tvId: string): boolean {
    if (this.applyingRemoteDepth > 0) return true;
    const until = this.suppressedTvUntil.get(tvId);
    return until !== undefined && until > Date.now();
  }

  private suppressTvId(tvId: string, ms = 450): void {
    this.suppressedTvUntil.set(tvId, Date.now() + ms);
  }

  private cleanupExpiredSuppression(): void {
    const now = Date.now();
    for (const [id, until] of this.suppressedTvUntil) {
      if (until <= now) this.suppressedTvUntil.delete(id);
    }
  }

  private scheduleReconcile(): void {
    if (!this.attached || !this.chart) return;
    if (this.reconcilePending) return;
    this.reconcilePending = true;
    this.reconcileQueue = this.reconcileQueue
      .then(async () => {
        this.reconcilePending = false;
        await this.reconcileNow();
      })
      .catch(() => {
        this.reconcilePending = false;
      });
  }

  private async reconcileNow(): Promise<void> {
    if (!this.attached || !this.chart) return;
    const room = this.state.room;

    // If no active room or viewing a different market than the room, clear Calovan TV overlays cleanly
    if (!room || !this.isMarketMatchingRoom()) {
      this.clearAllSyncedShapes();
      this.clearAllPositionLines();
      this.clearPointerCanvas();
      return;
    }

    // Wait until TradingView candles finish loading so timeScale() is non-empty
    try {
      if (this.chart.dataReady && !this.chart.dataReady()) {
        if (!this.waitingForDataReady) {
          this.waitingForDataReady = true;
          this.chart.dataReady(() => {
            this.waitingForDataReady = false;
            this.scheduleReconcile();
          });
        }
        return;
      }
    } catch {}

    this.syncViewportFromRoom(room);
    await this.reconcileDrawings(room);
    await this.reconcilePositions(room);
  }

  private getChartPaneMetrics(): {
    left: number;
    top: number;
    width: number;
    height: number;
  } | null {
    const doc = this.tvWin?.document;
    const canvas = this.pointerCanvas;
    if (!doc || !canvas) return null;
    const canvasRect = canvas.getBoundingClientRect();
    if (canvasRect.width <= 0 || canvasRect.height <= 0) return null;

    const paneEl =
      (doc.querySelector('canvas[data-name="pane-top-canvas"]') as HTMLElement | null) ??
      (doc.querySelector(".chart-gui-wrapper") as HTMLElement | null);
    if (paneEl) {
      const r = paneEl.getBoundingClientRect();
      if (r.width >= 80 && r.height >= 80) {
        return {
          left: r.left - canvasRect.left,
          top: r.top - canvasRect.top,
          width: r.width,
          height: r.height,
        };
      }
    }

    return {
      left: 0,
      top: 0,
      width: canvasRect.width,
      height: canvasRect.height,
    };
  }

  private syncViewportFromRoom(room: BridgeRoomProjection): void {
    if (!this.chart) return;
    if (!room.followingPresenter || room.presenterId === room.participantId) return;

    // 1. Sync timeframe first
    if (this.chart.setResolution && this.chart.resolution) {
      const targetRes = calovanTimeframeToTvResolution(room.viewport.timeframe);
      let currentRes = "";
      try {
        currentRes = String(this.chart.resolution() ?? "");
      } catch {
        return;
      }
      if (currentRes.toUpperCase() !== targetRes.toUpperCase()) {
        this.suppressIntervalUntil = Date.now() + 1_100;
        this.suppressViewportUntil = Date.now() + 1_400;
        try {
          void this.chart.setResolution(targetRes, () => {
            this.scheduleReconcile();
          });
        } catch {}
        return;
      }
    }

    // 2. Translate presenter's domain-space viewport to this viewer's screen width
    if (!this.chart.setVisibleRange || !room.viewport.rightTimeMs) return;
    const paneMetrics = this.getChartPaneMetrics();
    const paneWidth = paneMetrics?.width ?? this.iframe?.clientWidth ?? 800;
    const targetRange = computeResponsiveVisibleRange(room.viewport, paneWidth);
    if (!targetRange) return;

    let currentRange: { from: number; to: number } | null = null;
    try {
      currentRange = this.chart.getVisibleRange?.() ?? null;
    } catch {}

    if (!shouldSyncVisibleRange(currentRange, targetRange, room.viewport.timeframe)) {
      return;
    }

    this.suppressViewportUntil = Date.now() + 1_100;
    try {
      void Promise.resolve(this.chart.setVisibleRange(targetRange)).catch(() => {});
    } catch {}
  }

  private async reconcileDrawings(room: BridgeRoomProjection): Promise<void> {
    if (!this.chart) return;
    const desiredById = new Map<string, SyncedChartDrawing>();
    for (const d of room.drawings) desiredById.set(d.id, d);

    // 1. Remove shapes no longer in room
    for (const [roomId, tracked] of Array.from(this.roomToTv.entries())) {
      if (!desiredById.has(roomId)) {
        this.suppressTvId(tracked.tvId);
        this.roomToTv.delete(roomId);
        this.tvToRoom.delete(tracked.tvId);
        this.applyingRemoteDepth++;
        try {
          this.chart.removeEntity?.(tracked.tvId, { disableUndo: true });
        } catch {
          // Shape may already have been deleted by user or symbol change
        } finally {
          this.applyingRemoteDepth--;
        }
      }
    }

    // 2. Create or update desired shapes
    const canDrawGlobally = !room.hostOnlyDraw || room.isHost;
    for (const drawing of room.drawings) {
      const canEdit = canDrawGlobally && (drawing.authorId === room.participantId || room.isHost);
      const sig = drawingGeometrySignature(drawing);
      const tracked = this.roomToTv.get(drawing.id);

      if (tracked) {
        // Verify shape still exists on chart
        let shapeApi: TvShapeApi | null = null;
        try {
          shapeApi = this.chart.getShapeById?.(tracked.tvId) ?? null;
        } catch {
          shapeApi = null;
        }

        if (shapeApi) {
          try {
            shapeApi.setUserEditEnabled?.(canEdit);
            shapeApi.setSelectionEnabled?.(canEdit);
          } catch {}

          if (tracked.signature === sig && tracked.type === drawing.type) {
            tracked.revision = Math.max(tracked.revision, drawing.revision);
            continue;
          }

          // Check if position_setup flipped long <-> short (requires recreate)
          const polarityFlip =
            drawing.type === "position_setup" &&
            this.shapePolarityMismatched(tracked.tvId, drawing.targetPrice >= drawing.entryPrice);

          if (tracked.type === drawing.type && !polarityFlip) {
            const spec = this.buildSpec(drawing, room, canEdit);
            this.suppressTvId(tracked.tvId, 500);
            this.applyingRemoteDepth++;
            try {
              shapeApi.setPoints(spec.points);
              if (drawing.type === "position_setup") {
                shapeApi.setProperties({
                  profitLevel: spec.overrides.profitLevel,
                  stopLevel: spec.overrides.stopLevel,
                });
              }
              tracked.signature = sig;
              tracked.revision = drawing.revision;
              continue;
            } catch {
              // Fall through to recreate if setPoints fails
            } finally {
              this.applyingRemoteDepth--;
            }
          }

          // Recreate
          this.suppressTvId(tracked.tvId);
          this.applyingRemoteDepth++;
          try {
            this.chart.removeEntity?.(tracked.tvId, { disableUndo: true });
          } catch {} finally {
            this.applyingRemoteDepth--;
          }
        }

        this.roomToTv.delete(drawing.id);
        this.tvToRoom.delete(tracked.tvId);
      }

      await this.createShapeForRoomDrawing(drawing, canEdit);
    }
  }

  private shapePolarityMismatched(tvId: string, wantLong: boolean): boolean {
    try {
      const toolname = this.getInternalModel()?.getLineToolById?.(tvId)?.toolname;
      if (!toolname) return false;
      if (wantLong && toolname === "LineToolRiskRewardShort") return true;
      if (!wantLong && toolname === "LineToolRiskRewardLong") return true;
    } catch {}
    return false;
  }

  private buildSpec(drawing: SyncedChartDrawing, room: BridgeRoomProjection, canEdit: boolean) {
    const author = room.participants.find((p) => p.id === drawing.authorId);
    const authorLabel = roomParticipantDisplayLabel(author, drawing.authorId);
    const range = this.getVisibleTimeRangeSec();
    const anchorTimeSec = Math.round((range.from + range.to) / 2);
    return calovanDrawingToTvSpec(drawing, {
      tickSize: this.getTickSize(),
      anchorTimeSec,
      canEdit,
      authorLabel,
    });
  }

  private async createShapeForRoomDrawing(
    drawing: SyncedChartDrawing,
    canEdit: boolean,
  ): Promise<void> {
    if (!this.chart || !this.state.room) return;
    const spec = this.buildSpec(drawing, this.state.room, canEdit);
    const options: Record<string, unknown> = {
      shape: spec.shape,
      overrides: spec.overrides,
      lock: spec.lock,
      disableSelection: spec.disableSelection,
      disableSave: spec.disableSave,
      disableUndo: spec.disableUndo,
      ...(spec.filled !== undefined ? { filled: spec.filled } : {}),
      ...(spec.text ? { text: spec.text } : {}),
    };

    this.applyingRemoteDepth++;
    try {
      let tvId: string | null = null;
      if (spec.points.length === 1 && this.chart.createShape) {
        tvId = await this.chart.createShape(spec.points[0], options);
      } else if (this.chart.createMultipointShape) {
        tvId = await this.chart.createMultipointShape(spec.points, options);
      }
      if (tvId) {
        this.suppressTvId(tvId, 600);
        this.roomToTv.set(drawing.id, {
          tvId,
          type: drawing.type,
          revision: drawing.revision,
          signature: drawingGeometrySignature(drawing),
        });
        this.tvToRoom.set(tvId, drawing.id);
      }
    } catch {
      // Ignore if chart timeScale isn't ready yet; next dataReady/reconcile will retry
    } finally {
      this.applyingRemoteDepth--;
    }
  }

  private clearAllSyncedShapes(): void {
    if (!this.chart) {
      this.roomToTv.clear();
      this.tvToRoom.clear();
      return;
    }
    this.applyingRemoteDepth++;
    try {
      for (const tracked of this.roomToTv.values()) {
        this.suppressTvId(tracked.tvId);
        try {
          this.chart.removeEntity?.(tracked.tvId, { disableUndo: true });
        } catch {}
      }
    } finally {
      this.applyingRemoteDepth--;
    }
    this.roomToTv.clear();
    this.tvToRoom.clear();
  }

  private async reconcilePositions(room: BridgeRoomProjection): Promise<void> {
    if (!this.chart?.createPositionLine) return;

    const desiredIds = new Set(room.positions.map((p) => p.id));

    for (const [id, entry] of Array.from(this.positionLines.entries())) {
      if (!desiredIds.has(id)) {
        try {
          entry.adapter.remove?.();
        } catch {}
        this.positionLines.delete(id);
      }
    }

    for (const pos of room.positions) {
      if (!Number.isFinite(pos.entryPrice) || pos.entryPrice <= 0) continue;
      const owner = room.participants.find((p) => p.id === pos.participantId);
      const who = pos.isSelf ? "You" : roomParticipantDisplayLabel(owner, pos.participantId);
      const roe =
        this.state.markPrice > 0
          ? computePositionRoePercent(pos, this.state.markPrice)
          : pos.roePercent ?? null;
      const roeText = roe !== null ? ` (${formatSignedPercent(roe)})` : "";
      const sizeText = pos.sizeLabel ? ` · ${pos.sizeLabel}` : "";
      const text = `${who} · ${pos.leverage}x${sizeText}${roeText}`;
      const qty = pos.isLong ? "LONG" : "SHORT";
      const accent = pos.isLong ? "#C4F564" : "#FF766B";
      const signature = `${pos.entryPrice.toFixed(4)}|${text}|${qty}`;

      const existing = this.positionLines.get(pos.id);
      if (existing) {
        if (existing.signature === signature) continue;
        try {
          existing.adapter
            .setPrice?.(pos.entryPrice)
            ?.setText?.(text)
            ?.setQuantity?.(qty)
            ?.setLineColor?.(accent)
            ?.setBodyBorderColor?.(accent)
            ?.setQuantityBackgroundColor?.(accent);
          existing.signature = signature;
          continue;
        } catch {
          try {
            existing.adapter.remove?.();
          } catch {}
          this.positionLines.delete(pos.id);
        }
      }

      try {
        const adapter = await this.chart.createPositionLine();
        if (!adapter) continue;
        adapter
          .setPrice?.(pos.entryPrice)
          ?.setText?.(text)
          ?.setQuantity?.(qty)
          ?.setLineColor?.(accent)
          ?.setLineStyle?.(2)
          ?.setLineWidth?.(1)
          ?.setLineLength?.(12)
          ?.setBodyBackgroundColor?.("#151515")
          ?.setBodyBorderColor?.(accent)
          ?.setBodyTextColor?.("#F5F5F5")
          ?.setQuantityBackgroundColor?.(accent)
          ?.setQuantityBorderColor?.(accent)
          ?.setQuantityTextColor?.("#0A0A0A");
        this.positionLines.set(pos.id, { adapter, signature });
      } catch {
        // Ignore if chart is mid-transition
      }
    }
  }

  private clearAllPositionLines(): void {
    for (const entry of this.positionLines.values()) {
      try {
        entry.adapter.remove?.();
      } catch {}
    }
    this.positionLines.clear();
  }

  private handleLocalDrawingEvent(tvId: string, eventType: string): void {
    if (!this.attached || !this.chart) return;
    if (this.isSuppressed(tvId)) return;

    const room = this.state.room;
    if (!room || !this.isMarketMatchingRoom()) return;

    if (eventType === "remove") {
      const existingTimer = this.pendingEditTimers.get(tvId);
      if (existingTimer !== undefined) {
        window.clearTimeout(existingTimer);
        this.pendingEditTimers.delete(tvId);
      }
      const roomId = this.tvToRoom.get(tvId);
      if (!roomId) return;
      this.tvToRoom.delete(tvId);
      this.roomToTv.delete(roomId);
      const canDraw = !room.hostOnlyDraw || room.isHost;
      if (canDraw) {
        postToContent({ type: "TV_DRAWING_REMOVE", drawingId: roomId });
      }
      return;
    }

    if (
      eventType !== "create" &&
      eventType !== "move" &&
      eventType !== "points_changed" &&
      eventType !== "properties_changed"
    ) {
      return;
    }

    const canDraw = !room.hostOnlyDraw || room.isHost;
    if (!canDraw) return;

    const emitNow = () => {
      this.pendingEditTimers.delete(tvId);
      this.captureAndEmitLocalShape(tvId);
    };

    if (eventType === "create") {
      // Wait 1 frame so TradingView finishes populating Risk/Reward defaults
      const existingTimer = this.pendingEditTimers.get(tvId);
      if (existingTimer !== undefined) window.clearTimeout(existingTimer);
      this.pendingEditTimers.set(tvId, window.setTimeout(emitNow, 30));
    } else {
      const existingTimer = this.pendingEditTimers.get(tvId);
      if (existingTimer !== undefined) window.clearTimeout(existingTimer);
      this.pendingEditTimers.set(tvId, window.setTimeout(emitNow, 75));
    }
  }

  private captureAndEmitLocalShape(tvId: string): void {
    if (!this.attached || !this.chart || this.isSuppressed(tvId)) return;
    const room = this.state.room;
    if (!room || !this.isMarketMatchingRoom()) return;

    let shapeApi: TvShapeApi | null = null;
    try {
      shapeApi = this.chart.getShapeById?.(tvId) ?? null;
    } catch {
      return;
    }
    if (!shapeApi) return;

    // Determine tool name + exact Risk/Reward prices when available
    let toolName = "";
    let riskRewardPrices: TvRiskRewardPrices | undefined;
    try {
      const internal = this.getInternalModel()?.getLineToolById?.(tvId);
      if (internal?.toolname) toolName = internal.toolname;
      const childs = internal?.properties?.()?.childs?.();
      if (childs) {
        const entryVal = Number(childs.entryPrice?.value?.());
        const targetVal = Number(childs.targetPrice?.value?.());
        const stopVal = Number(childs.stopPrice?.value?.());
        if (Number.isFinite(entryVal) || Number.isFinite(targetVal) || Number.isFinite(stopVal)) {
          riskRewardPrices = {
            ...(Number.isFinite(entryVal) && entryVal > 0 ? { entryPrice: entryVal } : {}),
            ...(Number.isFinite(targetVal) && targetVal > 0 ? { targetPrice: targetVal } : {}),
            ...(Number.isFinite(stopVal) && stopVal > 0 ? { stopPrice: stopVal } : {}),
          };
        }
      }
    } catch {}

    if (!toolName) {
      try {
        toolName = this.chart.getAllShapes?.().find((s) => s.id === tvId)?.name ?? "";
      } catch {}
    }
    if (!toolName) return;

    let points: TvPoint[] = [];
    let props: Record<string, unknown> = {};
    try {
      points = shapeApi.getPoints();
      props = shapeApi.getProperties();
    } catch {
      return;
    }

    const existingRoomId = this.tvToRoom.get(tvId);
    const existingTracked = existingRoomId ? this.roomToTv.get(existingRoomId) : undefined;
    const roomId = existingRoomId ?? `tv-${tvId}`;
    const existingRoomDrawing = room.drawings.find((d) => d.id === roomId);

    // Don't hijack another trader's drawing if we aren't host
    if (
      existingRoomDrawing &&
      existingRoomDrawing.authorId !== room.participantId &&
      !room.isHost
    ) {
      return;
    }

    const nextRevision = Math.max(existingTracked?.revision ?? 0, existingRoomDrawing?.revision ?? 0) + 1;
    const res = this.getChartResolution() ?? "5";
    const defaultSpanSec = tvResolutionDurationSec(res) * 14;

    const drawing = tvShapeToCalovanDrawing(toolName, points, props, {
      id: roomId,
      authorId: existingRoomDrawing?.authorId ?? room.participantId,
      revision: nextRevision,
      tickSize: this.getTickSize(),
      defaultSpanSec,
      riskRewardPrices,
    });
    if (!drawing) return;

    const sig = drawingGeometrySignature(drawing);
    if (existingTracked && existingTracked.signature === sig && existingTracked.type === drawing.type) {
      return;
    }

    this.roomToTv.set(roomId, {
      tvId,
      type: drawing.type,
      revision: drawing.revision,
      signature: sig,
    });
    this.tvToRoom.set(tvId, roomId);
    postToContent({ type: "TV_DRAWING_UPSERT", drawing });
  }

  private handleLocalIntervalChanged(newInterval: string): void {
    if (Date.now() < this.suppressIntervalUntil) return;
    const room = this.state.room;
    if (!room || !this.isMarketMatchingRoom()) return;
    if (room.presenterId !== room.participantId) return;
    const tf = tvResolutionToCalovanTimeframe(String(newInterval));
    if (!tf) return;
    const range = this.getVisibleTimeRangeSec();
    const viewport = visibleRangeToRoomViewport(range, String(newInterval)) ?? {
      timeframe: tf,
      updatedAtMs: Date.now(),
    };
    this.lastViewportEmitSig = `${viewport.timeframe}:${viewport.rightTimeMs ?? 0}:${viewport.visibleCandles ?? 0}`;
    postToContent({ type: "TV_VIEWPORT_CHANGED", viewport });
  }

  private handleLocalVisibleRangeChanged(): void {
    if (Date.now() < this.suppressViewportUntil) return;
    const room = this.state.room;
    if (!room || !this.isMarketMatchingRoom()) return;
    if (room.presenterId !== room.participantId) return;

    if (this.viewportEmitTimer !== null) {
      window.clearTimeout(this.viewportEmitTimer);
    }
    this.viewportEmitTimer = window.setTimeout(() => {
      this.viewportEmitTimer = null;
      if (!this.attached || !this.chart || Date.now() < this.suppressViewportUntil) return;
      const latestRoom = this.state.room;
      if (!latestRoom || latestRoom.presenterId !== latestRoom.participantId) return;
      const res = this.getChartResolution();
      const range = this.getVisibleTimeRangeSec();
      if (!res) return;
      const viewport = visibleRangeToRoomViewport(range, res);
      if (!viewport) return;
      const sig = `${viewport.timeframe}:${Math.round((viewport.rightTimeMs ?? 0) / 10_000)}:${viewport.visibleCandles ?? 0}`;
      if (sig === this.lastViewportEmitSig) return;
      this.lastViewportEmitSig = sig;
      postToContent({ type: "TV_VIEWPORT_CHANGED", viewport });
    }, 220);
  }

  private handleChartResized(): void {
    if (!this.attached) return;
    // Immediately re-project active pointers onto resized pane dimensions
    if (this.getActiveRemotePointers().length > 0) {
      this.renderRemotePointers();
    } else {
      this.clearPointerCanvas();
    }
    // Re-adapt visible candle density cleanly after viewport resize / Side Panel toggle
    if (this.resizeReconcileTimer !== null) {
      window.clearTimeout(this.resizeReconcileTimer);
    }
    this.resizeReconcileTimer = window.setTimeout(() => {
      this.resizeReconcileTimer = null;
      const room = this.state.room;
      if (room && room.followingPresenter && room.presenterId !== room.participantId) {
        this.syncViewportFromRoom(room);
      }
    }, 240);
  }

  private handleLocalCrosshair(params: { time?: number; price?: number }): void {
    const room = this.state.room;
    if (!room || !this.isMarketMatchingRoom()) return;
    if (!this.state.laserEnabled && !this.altHeld) return;
    if (
      typeof params?.time !== "number" ||
      typeof params?.price !== "number" ||
      !Number.isFinite(params.time) ||
      !Number.isFinite(params.price)
    ) {
      return;
    }
    const now = Date.now();
    if (now - this.lastPointerEmitMs < 45) return;
    this.lastPointerEmitMs = now;
    this.pointerWasSent = true;
    postToContent({
      type: "TV_POINTER_MOVE",
      timeMs: Math.round(params.time * 1000),
      price: params.price,
    });
  }

  private clearLocalPointer(): void {
    if (!this.pointerWasSent) return;
    this.pointerWasSent = false;
    postToContent({ type: "TV_POINTER_MOVE", timeMs: null, price: null });
  }

  private mountPointerCanvas(win: TvIframeWindow): void {
    try {
      const doc = win.document;
      if (!doc) return;
      doc.getElementById(POINTER_CANVAS_ID)?.remove();
      const host =
        (doc.querySelector(".chart-container") as HTMLElement | null) ?? doc.body;
      if (!host) return;
      const canvas = doc.createElement("canvas");
      canvas.id = POINTER_CANVAS_ID;
      canvas.style.position = "absolute";
      canvas.style.inset = "0";
      canvas.style.width = "100%";
      canvas.style.height = "100%";
      canvas.style.pointerEvents = "none";
      canvas.style.zIndex = "95";
      host.appendChild(canvas);
      this.pointerCanvas = canvas;

      this.chartResizeObserver?.disconnect();
      const ResizeObs = (win as unknown as { ResizeObserver?: typeof ResizeObserver }).ResizeObserver ?? ResizeObserver;
      if (typeof ResizeObs === "function") {
        this.chartResizeObserver = new ResizeObs(() => {
          this.handleChartResized();
        });
        this.chartResizeObserver.observe(host);
      }
    } catch {}
  }

  private clearPointerCanvas(): void {
    const canvas = this.pointerCanvas;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (ctx) ctx.clearRect(0, 0, canvas.width, canvas.height);
  }

  private ensurePointerAnimationLoop(): void {
    const hasPointers = this.getActiveRemotePointers().length > 0;
    if (hasPointers && this.attached && this.pointerRafId === null) {
      const tick = () => {
        this.renderRemotePointers();
        if (this.getActiveRemotePointers().length > 0 && this.attached) {
          this.pointerRafId = window.requestAnimationFrame(tick);
        } else {
          this.clearPointerCanvas();
          this.pointerRafId = null;
        }
      };
      this.pointerRafId = window.requestAnimationFrame(tick);
    } else if (!hasPointers) {
      this.stopPointerAnimationLoop();
      this.clearPointerCanvas();
    }
  }

  private stopPointerAnimationLoop(): void {
    if (this.pointerRafId !== null) {
      window.cancelAnimationFrame(this.pointerRafId);
      this.pointerRafId = null;
    }
  }

  private getActiveRemotePointers(): RoomLaserPointer[] {
    const room = this.state.room;
    if (!room || !this.isMarketMatchingRoom()) return [];
    const now = Date.now();
    return Object.values(room.laserPointers).filter(
      (p) => p.participantId !== room.participantId && now - p.updatedAtMs < POINTER_TTL_MS,
    );
  }

  private projectToPaneLocal(timeSec: number, price: number): { x: number; y: number } | null {
    const model = this.getInternalModel();
    if (!model) return null;
    try {
      const mainSeries = model.mainSeries?.();
      const timeScale = model.timeScale?.();
      if (!mainSeries || !timeScale || timeScale.isEmpty?.()) return null;

      const priceScale = mainSeries.priceScale?.();
      const firstValue = mainSeries.firstValue?.();
      if (!priceScale || firstValue === null || firstValue === undefined) return null;

      const yLocal = priceScale.priceToCoordinate?.(price, firstValue);
      if (yLocal === null || yLocal === undefined || !Number.isFinite(yLocal)) return null;

      const points = timeScale.points?.();
      if (!points) return null;
      const barSec = tvResolutionDurationSec(this.getChartResolution() ?? "5");
      const leftIdx = points.closestIndexLeft?.(timeSec);

      let idx: number;
      if (leftIdx === null || leftIdx === undefined) {
        const range = points.range?.()?.value?.();
        if (!range) return null;
        const tFirst = points.valueAt?.(range.firstIndex);
        if (tFirst === null || tFirst === undefined) return null;
        idx = range.firstIndex - (tFirst - timeSec) / barSec;
      } else {
        idx = leftIdx;
        const tLeft = points.valueAt?.(leftIdx);
        const tRight = points.valueAt?.(leftIdx + 1);
        if (
          tLeft !== null &&
          tLeft !== undefined &&
          tRight !== null &&
          tRight !== undefined &&
          tRight > tLeft
        ) {
          idx = leftIdx + Math.max(0, Math.min(1, (timeSec - tLeft) / (tRight - tLeft)));
        } else if (tLeft !== null && tLeft !== undefined && timeSec > tLeft) {
          idx = leftIdx + (timeSec - tLeft) / barSec;
        }
      }

      const xLocal = timeScale.indexToCoordinate?.(idx);
      if (xLocal === null || xLocal === undefined || !Number.isFinite(xLocal)) return null;

      return { x: xLocal, y: yLocal };
    } catch {
      return null;
    }
  }

  private renderRemotePointers(): void {
    const canvas = this.pointerCanvas;
    const room = this.state.room;
    if (!canvas || !room) return;
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    const dpr = Math.min(this.tvWin?.devicePixelRatio || window.devicePixelRatio || 1, 2);
    const w = Math.round(rect.width * dpr);
    const h = Math.round(rect.height * dpr);
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }

    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, rect.width, rect.height);

    const pane = this.getChartPaneMetrics();
    if (!pane || pane.width <= 0 || pane.height <= 0) return;

    const pointers = this.getActiveRemotePointers();
    const now = Date.now();

    ctx.save();
    // Clip strictly to the active TradingView chart pane (never bleeding onto price/time axes or toolbar)
    ctx.beginPath();
    ctx.rect(pane.left, pane.top, pane.width, pane.height);
    ctx.clip();

    for (const ptr of pointers) {
      const local = this.projectToPaneLocal(ptr.timeMs / 1000, ptr.price);
      if (!local) continue;
      const x = pane.left + local.x;
      const y = pane.top + local.y;

      const age = now - ptr.updatedAtMs;
      const alpha = Math.max(0.18, 1 - age / POINTER_TTL_MS);
      const participant = room.participants.find((p) => p.id === ptr.participantId);
      const label = roomParticipantDisplayLabel(participant, ptr.participantId);
      ctx.font = "600 11px -apple-system, BlinkMacSystemFont, Inter, sans-serif";

      const isOffLeft = local.x < 4;
      const isOffRight = local.x > pane.width - 4;
      const isOffTop = local.y < 4;
      const isOffBottom = local.y > pane.height - 4;
      const isOffScreen = isOffLeft || isOffRight || isOffTop || isOffBottom;

      ctx.save();
      ctx.globalAlpha = alpha;

      if (isOffScreen) {
        // Directional edge indicator when presenter points outside this screen's visible window
        const arrow = isOffLeft ? "← " : isOffRight ? " →" : isOffTop ? "↑ " : "↓ ";
        const text = isOffRight ? `${label}${arrow}` : `${arrow}${label}`;
        const tw = ctx.measureText(text).width;
        const pillW = tw + 14;
        const pillH = 22;
        const cx = Math.max(
          pane.left + 8,
          Math.min(pane.left + pane.width - pillW - 8, x - pillW / 2),
        );
        const cy = Math.max(
          pane.top + 8,
          Math.min(pane.top + pane.height - pillH - 8, y - pillH / 2),
        );

        ctx.fillStyle = "rgba(15, 15, 15, 0.94)";
        ctx.strokeStyle = "#64D9E7";
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.roundRect(cx, cy, pillW, pillH, 999);
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = "#64D9E7";
        ctx.fillText(text, cx + 7, cy + 15);
      } else {
        const pulse = 1 + 0.25 * Math.sin(now / 140);

        // Outer neon glow ring
        ctx.beginPath();
        ctx.arc(x, y, 11 * pulse, 0, Math.PI * 2);
        ctx.fillStyle = "rgba(196, 245, 100, 0.24)";
        ctx.fill();

        // Crisp inner dot
        ctx.beginPath();
        ctx.arc(x, y, 4.5, 0, Math.PI * 2);
        ctx.fillStyle = "#C4F564";
        ctx.fill();
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = "#0A0A0A";
        ctx.stroke();

        // Participant badge pill (flips left automatically near right edge of pane)
        const tw = ctx.measureText(label).width;
        const pillW = tw + 14;
        const pillH = 20;
        const px =
          x + 12 + pillW <= pane.left + pane.width - 6
            ? x + 12
            : Math.max(pane.left + 6, x - pillW - 12);
        const py = Math.max(
          pane.top + 6,
          Math.min(pane.top + pane.height - pillH - 6, y - 10),
        );

        ctx.fillStyle = "rgba(15, 15, 15, 0.92)";
        ctx.strokeStyle = "#C4F564";
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.roundRect(px, py, pillW, pillH, 999);
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = "#F5F5F5";
        ctx.fillText(label, px + 7, py + 14);
      }
      ctx.restore();
    }
    ctx.restore();
  }
}
