export interface AutoPipCloseDecisionInput {
  autoPipOnClose: boolean;
  inRoom: boolean;
  isWindowClosing: boolean;
  remainingPhoenixTabs: number;
  standalonePipOpen: boolean;
  documentPipOpen?: boolean;
}

export interface AutoPipTabSwitchDecisionInput {
  autoPipOnTabSwitch: boolean;
  inRoom: boolean;
  leftPhoenixTab: boolean;
  enteredPhoenixTab: boolean;
  /** True when the newly activated tab belongs to this extension (e.g. mic-permission, passkey-auth, pip). */
  enteredExtensionPage: boolean;
  documentPipOpen: boolean;
  standalonePipOpen: boolean;
  dismissedForCurrentVisit: boolean;
}

export interface AutoInjectFloatingOverlayInput {
  autoPipOnTabSwitch: boolean;
  inRoom: boolean;
  isInjectableTab: boolean;
  enteredPhoenixTab: boolean;
  /** True when the tab belongs to this extension (e.g. mic-permission, passkey-auth, pip). */
  enteredExtensionPage: boolean;
  /** True while requesting/focusing the microphone permission flow. */
  micPermissionActive: boolean;
  /** True when manual OS-level Document PiP is currently open. */
  documentPipOpen: boolean;
  /** True when a manual standalone PiP window is open. */
  standalonePipOpen: boolean;
  dismissedForCurrentVisit: boolean;
}

/**
 * Returns true if `url` belongs to this extension's `chrome-extension://<id>/` origin.
 * Internal Calovan pages (`mic-permission.html`, `passkey-auth.html`, `pip.html`, etc.)
 * must never trigger Auto-PiP or floating overlay injection when activated.
 */
export function isInternalExtensionUrl(
  url: string | null | undefined,
  extensionOrigin: string,
): boolean {
  if (!url || !extensionOrigin) return false;
  const normalizedOrigin = extensionOrigin.endsWith("/") ? extensionOrigin : `${extensionOrigin}/`;
  return url.startsWith(normalizedOrigin);
}

/**
 * Returns true if `url` is a Phoenix Perps page (`phoenix.trade` / `www.phoenix.trade`),
 * which renders the native Phoenix HUD overlay instead of the cross-tab floating overlay.
 */
export function isPhoenixTradeUrl(url: string | null | undefined): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return false;
    const host = parsed.hostname.toLowerCase();
    return host === "phoenix.trade" || host === "www.phoenix.trade";
  } catch {
    return false;
  }
}

/**
 * Returns true if `url` is the hosted Calovan companion signer (`/sign`).
 * Ephemeral wallet-signing tabs must never receive the floating room overlay.
 */
export function isCalovanSignerUrl(
  url: string | null | undefined,
  signerOrigin = "https://live.calovan.xyz",
): boolean {
  if (!url || !signerOrigin) return false;
  const cleanOrigin = signerOrigin.replace(/\/+$/, "");
  return (
    url === `${cleanOrigin}/sign` ||
    url.startsWith(`${cleanOrigin}/sign?`) ||
    url.startsWith(`${cleanOrigin}/sign/`)
  );
}

/**
 * Returns true when Chrome allows injecting our floating Shadow DOM overlay into `url`:
 * regular HTTP/HTTPS web tabs, excluding `phoenix.trade`, internal extension pages
 * (including `mic-permission.html`), the hosted companion signer, and Chrome Web Store pages.
 */
export function isInjectableWebUrl(
  url: string | null | undefined,
  extensionOrigin: string,
  signerOrigin = "https://live.calovan.xyz",
): boolean {
  if (!url) return false;
  if (isInternalExtensionUrl(url, extensionOrigin)) return false;
  if (isPhoenixTradeUrl(url)) return false;
  if (isCalovanSignerUrl(url, signerOrigin)) return false;

  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return false;
    const host = parsed.hostname.toLowerCase();
    if (host === "chromewebstore.google.com") return false;
    if (host === "chrome.google.com" && parsed.pathname.startsWith("/webstore")) return false;
    return true;
  } catch {
    return false;
  }
}

export interface AnchorWindowRect {
  left?: number;
  top?: number;
  width?: number;
  height?: number;
}

export const PIP_FULL_WIDTH = 412;
export const PIP_FULL_HEIGHT = 532;

/**
 * Determines whether closing the last phoenix.trade tab should automatically follow
 * the user with Calovan's floating overlay on their active web tab. Strictly gated
 * to active Live Rooms and never duplicates manual Document PiP.
 */
export function shouldAutoSnapOnPhoenixClose(input: AutoPipCloseDecisionInput): boolean {
  if (!input.autoPipOnClose) return false;
  if (!input.inRoom) return false;
  if (input.isWindowClosing) return false;
  if (input.remainingPhoenixTabs > 0) return false;
  if (input.standalonePipOpen) return false;
  if (input.documentPipOpen) return false;
  return true;
}

/**
 * Legacy helper retained for backward compatibility with existing tests:
 * determines whether switching away from Phoenix should auto-follow.
 */
export function shouldAutoSnapOnTabSwitch(input: AutoPipTabSwitchDecisionInput): boolean {
  if (!input.autoPipOnTabSwitch) return false;
  if (!input.inRoom) return false;
  if (!input.leftPhoenixTab) return false;
  if (input.enteredPhoenixTab) return false;
  if (input.enteredExtensionPage) return false;
  if (input.documentPipOpen || input.standalonePipOpen) return false;
  if (input.dismissedForCurrentVisit) return false;
  return true;
}

/**
 * Determines whether the intelligent in-tab floating overlay should auto-inject onto
 * the currently active web tab.
 *
 * Invariants:
 * - Only while in an active Live Room (`inRoom === true`) with `autoPipOnTabSwitch` enabled.
 * - Never on `phoenix.trade`, internal extension pages (`mic-permission.html`, `passkey-auth.html`, etc.),
 *   restricted browser pages (`chrome://`, Web Store), or while microphone permission is being requested.
 * - Strictly mutually exclusive with manual OS-level Document PiP (`documentPipOpen`) and standalone PiP.
 */
export function shouldAutoInjectFloatingOverlay(input: AutoInjectFloatingOverlayInput): boolean {
  if (!input.autoPipOnTabSwitch) return false;
  if (!input.inRoom) return false;
  if (!input.isInjectableTab) return false;
  if (input.enteredPhoenixTab) return false;
  if (input.enteredExtensionPage) return false;
  if (input.micPermissionActive) return false;
  if (input.documentPipOpen || input.standalonePipOpen) return false;
  if (input.dismissedForCurrentVisit) return false;
  return true;
}

/**
 * Computes top-right docked coordinates for a manual standalone PiP window relative to
 * the anchor Chrome window.
 */
export function computePipWindowBounds(
  anchor: AnchorWindowRect | null | undefined,
  width = PIP_FULL_WIDTH,
  height = PIP_FULL_HEIGHT,
): { left: number; top: number; width: number; height: number } {
  const winLeft = Number.isFinite(anchor?.left) ? Number(anchor!.left) : 0;
  const winTop = Number.isFinite(anchor?.top) ? Number(anchor!.top) : 0;
  const winWidth =
    Number.isFinite(anchor?.width) && Number(anchor!.width) > width ? Number(anchor!.width) : 1280;

  const left = Math.max(0, Math.round(winLeft + winWidth - width - 16));
  const top = Math.max(0, Math.round(winTop + 72));
  return { left, top, width, height };
}
