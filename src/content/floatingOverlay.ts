/**
 * Lightweight, on-demand Shadow DOM floating overlay injected into active non-Phoenix
 * web tabs while the user is in a Calovan Live Room (and manual OS-level Document PiP
 * is not open).
 *
 * Renders the exact same `PhoenixPipTerminal` UI via an isolated `chrome-extension://`
 * `pip.html` iframe so third-party site CSPs (e.g. X/Twitter) never block Phoenix/Jupiter
 * APIs, WebSockets, or icons, while the top-level drag bar lets the user drag across the
 * viewport or click "Pop out" to promote into true OS-level always-on-top Document PiP
 * with strict mutual exclusion.
 */
import { PIP_FULL_HEIGHT, PIP_FULL_WIDTH } from "../background/autoPipPolicy";
import type { BackgroundToUiMessage, UiToBackgroundMessage } from "../shared/extensionMessages";

interface DocumentPictureInPictureOptions {
  width?: number;
  height?: number;
  disallowReturnToOpener?: boolean;
}

interface DocumentPictureInPictureApi {
  readonly window: Window | null;
  requestWindow(options?: DocumentPictureInPictureOptions): Promise<Window>;
}

interface SavedOverlayPos {
  rightOffset: number;
  top: number;
}

interface OverlayShowPayload {
  symbol: string;
  roomId: string;
  defaultTab: "perps" | "predict" | "room";
}

const HOST_ID = "calovan-floating-overlay-root";
const POS_STORAGE_KEY = "calovan.floatingOverlayPos.v1";
const HEADER_HEIGHT = 34;
const VIEWPORT_MARGIN = 12;

declare global {
  interface Window {
    __calovanFloatingOverlayInstalled?: boolean;
  }
}

function getDocumentPipApi(): DocumentPictureInPictureApi | null {
  const api = (window as unknown as { documentPictureInPicture?: DocumentPictureInPictureApi })
    .documentPictureInPicture;
  if (!api || typeof api.requestWindow !== "function") return null;
  return api;
}

function sendBackgroundMessage(msg: UiToBackgroundMessage): void {
  try {
    void chrome.runtime.sendMessage(msg).catch(() => {});
  } catch {
    // Extension context invalidated during reload
  }
}

function buildPipUrl(payload: OverlayShowPayload, mode: "embedded" | "pip"): string {
  const params = new URLSearchParams();
  params.set(mode === "embedded" ? "embedded" : "pip", "1");
  if (payload.symbol) params.set("symbol", payload.symbol);
  params.set("tab", payload.defaultTab);
  return chrome.runtime.getURL(`pip.html?${params.toString()}`);
}

function createSvgElement(
  tag: string,
  attrs: Record<string, string>,
  children: Array<[string, Record<string, string>]> = [],
): SVGElement {
  const ns = "http://www.w3.org/2000/svg";
  const el = document.createElementNS(ns, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  for (const [childTag, childAttrs] of children) {
    const child = document.createElementNS(ns, childTag);
    for (const [k, v] of Object.entries(childAttrs)) child.setAttribute(k, v);
    el.appendChild(child);
  }
  return el;
}

function createPipIcon(): SVGElement {
  return createSvgElement(
    "svg",
    {
      width: "13",
      height: "13",
      viewBox: "0 0 24 24",
      fill: "none",
      stroke: "currentColor",
      "stroke-width": "2",
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
    },
    [
      ["path", { d: "M21 9V6a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v10c0 1.1.9 2 2 2h4" }],
      ["rect", { width: "10", height: "7", x: "12", y: "13", rx: "2" }],
    ],
  );
}

function createCloseIcon(): SVGElement {
  return createSvgElement(
    "svg",
    {
      width: "13",
      height: "13",
      viewBox: "0 0 24 24",
      fill: "none",
      stroke: "currentColor",
      "stroke-width": "2",
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
    },
    [
      ["path", { d: "M18 6 6 18" }],
      ["path", { d: "m6 6 12 12" }],
    ],
  );
}

function createGripIcon(): SVGElement {
  return createSvgElement(
    "svg",
    {
      width: "12",
      height: "12",
      viewBox: "0 0 24 24",
      fill: "currentColor",
      opacity: "0.55",
    },
    [
      ["circle", { cx: "9", cy: "6", r: "1.6" }],
      ["circle", { cx: "15", cy: "6", r: "1.6" }],
      ["circle", { cx: "9", cy: "12", r: "1.6" }],
      ["circle", { cx: "15", cy: "12", r: "1.6" }],
      ["circle", { cx: "9", cy: "18", r: "1.6" }],
      ["circle", { cx: "15", cy: "18", r: "1.6" }],
    ],
  );
}

if (!window.__calovanFloatingOverlayInstalled) {
  window.__calovanFloatingOverlayInstalled = true;

  let hostEl: HTMLDivElement | null = null;
  let cardEl: HTMLDivElement | null = null;
  let iframeEl: HTMLIFrameElement | null = null;
  let docPipWin: Window | null = null;
  let docPipIframe: HTMLIFrameElement | null = null;
  let activePayload: OverlayShowPayload = { symbol: "SOL", roomId: "", defaultTab: "room" };
  let currentLeft = Math.max(VIEWPORT_MARGIN, window.innerWidth - PIP_FULL_WIDTH - 16);
  let currentTop = 16;
  let cleanupListeners: Array<() => void> = [];

  const extensionOrigin = chrome.runtime.getURL("").replace(/\/+$/, "");

  const computeCardWidth = () =>
    Math.max(300, Math.min(PIP_FULL_WIDTH, window.innerWidth - VIEWPORT_MARGIN * 2));

  const computeFrameHeight = () =>
    Math.max(320, Math.min(PIP_FULL_HEIGHT, window.innerHeight - HEADER_HEIGHT - VIEWPORT_MARGIN * 2));

  const applyClampedPosition = (nextLeft: number, nextTop: number) => {
    const cardW = computeCardWidth();
    const frameH = computeFrameHeight();
    const maxLeft = Math.max(VIEWPORT_MARGIN, window.innerWidth - cardW - VIEWPORT_MARGIN);
    const maxTop = Math.max(VIEWPORT_MARGIN, window.innerHeight - HEADER_HEIGHT - VIEWPORT_MARGIN);
    currentLeft = Math.round(Math.max(VIEWPORT_MARGIN, Math.min(maxLeft, nextLeft)));
    currentTop = Math.round(Math.max(VIEWPORT_MARGIN, Math.min(maxTop, nextTop)));
    if (cardEl) {
      cardEl.style.width = `${cardW}px`;
      cardEl.style.left = `${currentLeft}px`;
      cardEl.style.top = `${currentTop}px`;
    }
    if (iframeEl) {
      iframeEl.style.height = `${frameH}px`;
    }
  };

  const persistPosition = () => {
    const cardW = computeCardWidth();
    const rightOffset = Math.max(VIEWPORT_MARGIN, window.innerWidth - (currentLeft + cardW));
    const saved: SavedOverlayPos = { rightOffset, top: currentTop };
    try {
      void chrome.storage.local.set({ [POS_STORAGE_KEY]: saved }).catch(() => {});
    } catch {
      // Non-fatal
    }
  };

  const restorePosition = () => {
    try {
      chrome.storage.local.get(POS_STORAGE_KEY, (items) => {
        if (chrome.runtime.lastError) return;
        const saved = items?.[POS_STORAGE_KEY] as Partial<SavedOverlayPos> | undefined;
        if (!cardEl || !saved) return;
        const cardW = computeCardWidth();
        const rightOffset =
          typeof saved.rightOffset === "number" && Number.isFinite(saved.rightOffset)
            ? saved.rightOffset
            : 16;
        const top =
          typeof saved.top === "number" && Number.isFinite(saved.top) ? saved.top : 16;
        applyClampedPosition(window.innerWidth - cardW - rightOffset, top);
      });
    } catch {
      // Non-fatal
    }
  };

  const unmountInPageOverlay = () => {
    for (const fn of cleanupListeners) {
      try {
        fn();
      } catch {}
    }
    cleanupListeners = [];

    if (hostEl) {
      hostEl.remove();
      hostEl = null;
    } else {
      const existing = document.getElementById(HOST_ID);
      if (existing) existing.remove();
    }
    cardEl = null;
    iframeEl = null;
  };

  const closeDocumentPip = () => {
    const win = docPipWin;
    docPipWin = null;
    docPipIframe = null;
    if (win && !win.closed) {
      try {
        win.close();
      } catch {}
    }
  };

  const promoteToDocumentPip = async () => {
    const api = getDocumentPipApi();
    if (!api) return;

    if (docPipWin && !docPipWin.closed) {
      try {
        docPipWin.focus();
      } catch {}
      unmountInPageOverlay();
      return;
    }

    const payloadSnapshot: OverlayShowPayload = { ...activePayload };

    try {
      // Called before the first await so requestWindow runs synchronously inside the click gesture.
      const pipWin = await api.requestWindow({
        width: PIP_FULL_WIDTH,
        height: PIP_FULL_HEIGHT,
        disallowReturnToOpener: false,
      });

      // Strict mutual exclusion: immediately remove the in-page floating overlay.
      unmountInPageOverlay();

      const doc = pipWin.document;
      doc.title = `${payloadSnapshot.symbol || "SOL"} · Calovan Live`;
      doc.documentElement.style.cssText =
        "margin:0;padding:0;width:100%;height:100%;background:#000000;color-scheme:dark;overflow:hidden;";
      doc.body.style.cssText =
        "margin:0;padding:0;width:100vw;height:100vh;background:#000000;overflow:hidden;";

      const frame = doc.createElement("iframe");
      frame.src = buildPipUrl(payloadSnapshot, "pip");
      frame.allow = "clipboard-write";
      frame.style.cssText =
        "width:100%;height:100%;border:0;display:block;background:#000000;";
      doc.body.appendChild(frame);

      docPipWin = pipWin;
      docPipIframe = frame;

      const onPipFrameMessage = (event: MessageEvent) => {
        if (event.origin !== extensionOrigin) return;
        if (docPipIframe && event.source !== docPipIframe.contentWindow) return;
        const data = event.data as { source?: string; type?: string } | null;
        if (data?.source === "calovan-pip-frame" && data.type === "CLOSE_DOCUMENT_PIP") {
          closeDocumentPip();
        }
      };
      pipWin.addEventListener("message", onPipFrameMessage);

      pipWin.addEventListener(
        "pagehide",
        () => {
          pipWin.removeEventListener("message", onPipFrameMessage);
          if (docPipWin === pipWin) {
            docPipWin = null;
            docPipIframe = null;
          }
          sendBackgroundMessage({
            type: "SET_DOCUMENT_PIP_OPEN",
            open: false,
            dismissed: true,
          });
        },
        { once: true },
      );

      sendBackgroundMessage({ type: "SET_DOCUMENT_PIP_OPEN", open: true });
    } catch {
      // Keep in-page floating overlay visible if Chrome declines Document PiP
    }
  };

  const mountInPageOverlay = (payload: OverlayShowPayload) => {
    activePayload = payload;

    // Strict mutual exclusion: never show in-page overlay while OS-level Document PiP is open.
    if (docPipWin && !docPipWin.closed) {
      unmountInPageOverlay();
      return;
    }

    if (hostEl && cardEl && iframeEl) {
      applyClampedPosition(currentLeft, currentTop);
      return;
    }

    unmountInPageOverlay();

    const host = document.createElement("div");
    host.id = HOST_ID;
    host.style.cssText =
      "position:fixed;z-index:2147483647;top:0;left:0;width:0;height:0;pointer-events:none;";
    document.documentElement.appendChild(host);

    const shadow = host.attachShadow({ mode: "open", delegatesFocus: true });

    const style = document.createElement("style");
    style.textContent = `
      :host { all: initial; }
      * { box-sizing: border-box; }
      .cal-float-card {
        position: fixed;
        display: flex;
        flex-direction: column;
        border-radius: 16px;
        overflow: hidden;
        background: #000000;
        border: 1px solid rgba(255, 255, 255, 0.14);
        box-shadow: 0 22px 54px rgba(0, 0, 0, 0.72), 0 0 0 1px rgba(0, 0, 0, 0.8);
        pointer-events: auto;
        font-family: -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", Roboto, sans-serif;
        color: #F5F7FA;
        -webkit-font-smoothing: antialiased;
      }
      .cal-float-bar {
        height: ${HEADER_HEIGHT}px;
        padding: 0 8px 0 10px;
        background: #0E0E0E;
        border-bottom: 1px solid rgba(255, 255, 255, 0.08);
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        cursor: grab;
        user-select: none;
        touch-action: none;
      }
      .cal-float-bar.dragging {
        cursor: grabbing;
      }
      .cal-float-title {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        min-width: 0;
        font-size: 11.5px;
        font-weight: 600;
        color: #D4D7DD;
        letter-spacing: -0.01em;
      }
      .cal-float-dot {
        width: 6px;
        height: 6px;
        border-radius: 999px;
        background: #C4F564;
        box-shadow: 0 0 8px rgba(196, 245, 100, 0.75);
        flex-shrink: 0;
      }
      .cal-float-badge {
        font-variant-numeric: tabular-nums;
        color: #8B93A1;
        font-weight: 500;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .cal-float-actions {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        flex-shrink: 0;
      }
      .cal-float-btn {
        appearance: none;
        border: 1px solid rgba(255, 255, 255, 0.1);
        background: rgba(255, 255, 255, 0.04);
        color: #C7CBD4;
        height: 22px;
        padding: 0 7px;
        border-radius: 999px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 4px;
        font-size: 10.5px;
        font-weight: 600;
        cursor: pointer;
        transition: background 120ms ease, border-color 120ms ease, color 120ms ease;
      }
      .cal-float-btn:hover {
        background: rgba(255, 255, 255, 0.11);
        color: #FFFFFF;
      }
      .cal-float-btn--pip {
        color: #64D9E7;
        border-color: rgba(100, 217, 231, 0.3);
        background: rgba(100, 217, 231, 0.08);
      }
      .cal-float-btn--pip:hover {
        background: rgba(100, 217, 231, 0.18);
        border-color: rgba(100, 217, 231, 0.55);
        color: #9EEAF4;
      }
      .cal-float-btn--close {
        width: 22px;
        padding: 0;
      }
      .cal-float-frame {
        width: 100%;
        border: 0;
        display: block;
        background: #000000;
      }
    `;
    shadow.appendChild(style);

    const card = document.createElement("div");
    card.className = "cal-float-card";

    const bar = document.createElement("div");
    bar.className = "cal-float-bar";

    const titleWrap = document.createElement("div");
    titleWrap.className = "cal-float-title";
    titleWrap.appendChild(createGripIcon());

    const liveDot = document.createElement("span");
    liveDot.className = "cal-float-dot";
    titleWrap.appendChild(liveDot);

    const titleLabel = document.createElement("span");
    titleLabel.textContent = "Calovan Live";
    titleWrap.appendChild(titleLabel);
    bar.appendChild(titleWrap);

    const actions = document.createElement("div");
    actions.className = "cal-float-actions";
    actions.addEventListener("pointerdown", (e) => e.stopPropagation());

    if (getDocumentPipApi()) {
      const pipBtn = document.createElement("button");
      pipBtn.type = "button";
      pipBtn.className = "cal-float-btn cal-float-btn--pip";
      pipBtn.title = "Pop out OS-level always-on-top Picture-in-Picture (floats above all apps)";
      pipBtn.setAttribute("aria-label", "Pop out OS-level Picture-in-Picture");
      pipBtn.appendChild(createPipIcon());
      const pipText = document.createElement("span");
      pipText.textContent = "PiP";
      pipBtn.appendChild(pipText);
      pipBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        void promoteToDocumentPip();
      });
      actions.appendChild(pipBtn);
    }

    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "cal-float-btn cal-float-btn--close";
    closeBtn.title = "Hide floating room overlay";
    closeBtn.setAttribute("aria-label", "Hide floating room overlay");
    closeBtn.appendChild(createCloseIcon());
    closeBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      unmountInPageOverlay();
      sendBackgroundMessage({ type: "DISMISS_FLOATING_OVERLAY" });
    });
    actions.appendChild(closeBtn);
    bar.appendChild(actions);

    const frame = document.createElement("iframe");
    frame.className = "cal-float-frame";
    frame.src = buildPipUrl(payload, "embedded");
    frame.allow = "clipboard-write";

    card.appendChild(bar);
    card.appendChild(frame);
    shadow.appendChild(card);

    hostEl = host;
    cardEl = card;
    iframeEl = frame;

    applyClampedPosition(window.innerWidth - computeCardWidth() - 16, 16);
    restorePosition();

    // Smooth dragging across the viewport without losing pointer capture over the iframe
    let dragging = false;
    let dragOffsetX = 0;
    let dragOffsetY = 0;

    const onPointerDown = (e: PointerEvent) => {
      if (e.button !== 0) return;
      dragging = true;
      dragOffsetX = e.clientX - currentLeft;
      dragOffsetY = e.clientY - currentTop;
      bar.classList.add("dragging");
      if (iframeEl) iframeEl.style.pointerEvents = "none";
      try {
        bar.setPointerCapture(e.pointerId);
      } catch {}
    };

    const onPointerMove = (e: PointerEvent) => {
      if (!dragging) return;
      applyClampedPosition(e.clientX - dragOffsetX, e.clientY - dragOffsetY);
    };

    const endDrag = () => {
      if (!dragging) return;
      dragging = false;
      bar.classList.remove("dragging");
      if (iframeEl) iframeEl.style.pointerEvents = "";
      persistPosition();
    };

    const onWindowResize = () => {
      applyClampedPosition(currentLeft, currentTop);
    };

    bar.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", endDrag);
    window.addEventListener("pointercancel", endDrag);
    window.addEventListener("resize", onWindowResize);

    cleanupListeners.push(() => {
      bar.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", endDrag);
      window.removeEventListener("pointercancel", endDrag);
      window.removeEventListener("resize", onWindowResize);
    });
  };

  chrome.runtime.onMessage.addListener((rawMsg: BackgroundToUiMessage, _sender, sendResponse) => {
    if (!rawMsg || typeof rawMsg.type !== "string") return;
    switch (rawMsg.type) {
      case "SHOW_FLOATING_OVERLAY": {
        mountInPageOverlay({
          symbol: rawMsg.symbol || "SOL",
          roomId: rawMsg.roomId || "",
          defaultTab: rawMsg.defaultTab ?? "room",
        });
        sendResponse({ ok: true, documentPipOpen: Boolean(docPipWin && !docPipWin.closed) });
        return;
      }
      case "HIDE_FLOATING_OVERLAY": {
        unmountInPageOverlay();
        sendResponse({ ok: true });
        return;
      }
      case "CLOSE_DOCUMENT_PIP": {
        closeDocumentPip();
        sendResponse({ ok: true });
        return;
      }
      default:
        return;
    }
  });
}
