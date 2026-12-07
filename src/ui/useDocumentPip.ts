import { useCallback, useEffect, useRef, useState } from "react";

interface DocumentPictureInPictureOptions {
  width?: number;
  height?: number;
  disallowReturnToOpener?: boolean;
}

interface DocumentPictureInPictureApi {
  readonly window: Window | null;
  requestWindow(options?: DocumentPictureInPictureOptions): Promise<Window>;
}

function getDocumentPipApi(): DocumentPictureInPictureApi | null {
  const api = (window as unknown as { documentPictureInPicture?: DocumentPictureInPictureApi })
    .documentPictureInPicture;
  if (!api || typeof api.requestWindow !== "function") return null;
  return api;
}

function injectPipStyles(pipWin: Window, cssText?: string): void {
  const doc = pipWin.document;
  doc.documentElement.style.background = "#05070b";
  doc.documentElement.style.colorScheme = "dark";
  doc.body.style.margin = "0";
  doc.body.style.padding = "0";
  doc.body.style.background = "#05070b";
  doc.body.style.color = "#F5F7FA";
  doc.body.style.overflow = "hidden";
  doc.body.style.height = "100vh";
  doc.body.style.width = "100vw";

  const baseReset = `
    html, body, #calovan-pip-mount {
      margin: 0;
      padding: 0;
      width: 100%;
      height: 100%;
      background: #05070b;
      color: #F5F7FA;
      overflow: hidden;
      font-family: -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", Roboto, sans-serif;
      -webkit-font-smoothing: antialiased;
    }
    * { box-sizing: border-box; }
  `;

  let combinedCss = baseReset;
  if (cssText) {
    combinedCss += "\n" + cssText;
  } else {
    // Copy same-origin extension stylesheets (e.g. when spawned from Side Panel)
    for (const sheet of Array.from(document.styleSheets)) {
      try {
        const rules = Array.from(sheet.cssRules)
          .map((r) => r.cssText)
          .join("\n");
        combinedCss += "\n" + rules;
      } catch {
        // Ignore cross-origin host stylesheets
      }
    }
  }

  try {
    const PipSheet = (pipWin as unknown as { CSSStyleSheet?: typeof CSSStyleSheet }).CSSStyleSheet;
    if (PipSheet && "adoptedStyleSheets" in doc) {
      const sheet = new PipSheet();
      sheet.replaceSync(combinedCss);
      doc.adoptedStyleSheets = [sheet];
      return;
    }
  } catch {
    // Fallback to inline style tag
  }

  const styleEl = doc.createElement("style");
  styleEl.textContent = combinedCss;
  doc.head.appendChild(styleEl);
}

export interface OpenPipOverrides {
  width?: number;
  height?: number;
  title?: string;
}

export interface UseDocumentPipOptions {
  width?: number;
  height?: number;
  title?: string;
  cssText?: string;
}

/**
 * Opens and manages a true OS-level always-on-top Chrome Document Picture-in-Picture window
 * as a clean React portal container, styled identically to Calovan with automatic teardown.
 */
export function useDocumentPip(options: UseDocumentPipOptions = {}) {
  const { width = 396, height = 610, title = "Calovan · Phoenix PiP", cssText } = options;
  const supported = Boolean(getDocumentPipApi());

  const [pipWindow, setPipWindow] = useState<Window | null>(null);
  const [pipContainer, setPipContainer] = useState<HTMLElement | null>(null);
  const [error, setError] = useState<string | null>(null);
  const pipWinRef = useRef<Window | null>(null);

  const closePip = useCallback(() => {
    const win = pipWinRef.current;
    pipWinRef.current = null;
    setPipWindow(null);
    setPipContainer(null);
    if (win && !win.closed) {
      try {
        win.close();
      } catch {}
    }
  }, []);

  const openPip = useCallback(
    async (overrides?: OpenPipOverrides) => {
      setError(null);
      const api = getDocumentPipApi();
      if (!api) {
        setError("Picture-in-Picture requires Chrome 116+.");
        return false;
      }

      const targetW = overrides?.width ?? width;
      const targetH = overrides?.height ?? height;
      const targetTitle = overrides?.title ?? title;

      // If already open, resize if requested and focus cleanly
      if (pipWinRef.current && !pipWinRef.current.closed) {
        try {
          if (overrides?.width && overrides?.height) {
            pipWinRef.current.resizeTo(targetW, targetH);
          }
          pipWinRef.current.focus();
        } catch {}
        return true;
      }

      try {
        const win = await api.requestWindow({
          width: targetW,
          height: targetH,
          disallowReturnToOpener: false,
        });
        win.document.title = targetTitle;
        injectPipStyles(win, cssText);

        const mount = win.document.createElement("div");
        mount.id = "calovan-pip-mount";
        win.document.body.appendChild(mount);

        const handlePageHide = () => {
          if (pipWinRef.current === win) {
            pipWinRef.current = null;
            setPipWindow(null);
            setPipContainer(null);
          }
        };
        win.addEventListener("pagehide", handlePageHide, { once: true });

        pipWinRef.current = win;
        setPipWindow(win);
        setPipContainer(mount);
        return true;
      } catch (err) {
        const msg =
          err instanceof Error ? err.message : "Could not open Picture-in-Picture window.";
        setError(msg);
        return false;
      }
    },
    [width, height, title, cssText],
  );

  const resizePip = useCallback((nextWidth: number, nextHeight: number) => {
    const win = pipWinRef.current;
    if (!win || win.closed) return;
    try {
      win.resizeTo(nextWidth, nextHeight);
    } catch {
      // Chrome requires resizeTo() to run synchronously inside a user gesture
    }
  }, []);

  const togglePip = useCallback(
    async (overrides?: OpenPipOverrides) => {
      if (pipWinRef.current && !pipWinRef.current.closed) {
        closePip();
        return;
      }
      await openPip(overrides);
    },
    [closePip, openPip],
  );

  useEffect(() => {
    return () => {
      const win = pipWinRef.current;
      pipWinRef.current = null;
      if (win && !win.closed) {
        try {
          win.close();
        } catch {}
      }
    };
  }, []);

  return {
    supported,
    isOpen: Boolean(pipWindow && pipContainer),
    pipWindow,
    pipContainer,
    error,
    openPip,
    closePip,
    resizePip,
    togglePip,
  };
}
