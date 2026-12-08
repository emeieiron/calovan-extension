import type { UserPreferences } from "../shared/roomTypes";

export interface MinimalMessageSender {
  id?: string;
  url?: string;
  origin?: string;
  frameId?: number;
  tab?: { id?: number; url?: string; windowId?: number };
}

function resolveSenderUrl(sender: MinimalMessageSender): string {
  return (sender.url ?? sender.tab?.url ?? "").trim();
}

/**
 * True only when the message comes from our own extension (`chrome-extension://<runtimeId>/...`)
 * and NOT from a content script injected into a third-party website.
 */
export function isExtensionPageSender(
  sender: MinimalMessageSender,
  runtimeId: string,
): boolean {
  if (!runtimeId || sender.id !== runtimeId) return false;
  const prefix = `chrome-extension://${runtimeId}/`;
  const url = resolveSenderUrl(sender);
  if (url) return url.startsWith(prefix);
  // Popup/sidepanel/service worker calls without a tab always belong to the extension itself
  return !sender.tab;
}

/** True only when the message comes from `chrome-extension://<runtimeId>/offscreen.html`. */
export function isOffscreenSender(
  sender: MinimalMessageSender,
  runtimeId: string,
): boolean {
  if (!runtimeId || sender.id !== runtimeId) return false;
  const url = resolveSenderUrl(sender);
  return url === `chrome-extension://${runtimeId}/offscreen.html`;
}

/** True only when the message comes from `chrome-extension://<runtimeId>/passkey-auth.html`. */
export function isPasskeyAuthSender(
  sender: MinimalMessageSender,
  runtimeId: string,
): boolean {
  if (!runtimeId || sender.id !== runtimeId) return false;
  const url = resolveSenderUrl(sender);
  return url.startsWith(`chrome-extension://${runtimeId}/passkey-auth.html`);
}

/** True only when the message comes from the hosted Calovan companion signer (`/sign`). */
export function isHostedSignerSender(
  sender: MinimalMessageSender,
  runtimeId: string,
  signerOrigin: string,
): boolean {
  if (!runtimeId || sender.id !== runtimeId) return false;
  const cleanOrigin = signerOrigin.replace(/\/+$/, "");
  const url = resolveSenderUrl(sender);
  return url === `${cleanOrigin}/sign` || url.startsWith(`${cleanOrigin}/sign?`) || url.startsWith(`${cleanOrigin}/sign/`);
}

/** True for our own extension pages OR content scripts injected on `phoenix.trade`. */
export function isTrustedCalovanUiSender(
  sender: MinimalMessageSender,
  runtimeId: string,
): boolean {
  if (isExtensionPageSender(sender, runtimeId)) return true;
  if (!runtimeId || sender.id !== runtimeId) return false;
  const url = resolveSenderUrl(sender);
  return url.startsWith("https://www.phoenix.trade/") || url.startsWith("https://phoenix.trade/");
}

/**
 * True only for top-level content scripts injected by our extension into tabs explicitly
 * tracked as hosting the auto-injected floating overlay or an active Document PiP opener.
 */
export function isTrackedFloatingOverlaySender(
  sender: MinimalMessageSender,
  runtimeId: string,
  allowedTabIds: ReadonlySet<number>,
): boolean {
  if (!runtimeId || sender.id !== runtimeId) return false;
  if (sender.frameId !== undefined && sender.frameId !== 0) return false;
  const tabId = sender.tab?.id;
  return typeof tabId === "number" && allowedTabIds.has(tabId);
}

/**
 * Allowlists only user-editable UI preferences, preventing content scripts or stale messages
 * from injecting arbitrary backend endpoints (`roomBaseUrl`, `solanaRpcUrl`, `jupiterApiKey`).
 */
export function sanitizePreferencePatch(
  raw: Partial<UserPreferences> | Record<string, unknown> | undefined,
): Partial<UserPreferences> {
  if (!raw || typeof raw !== "object") return {};
  const out: Partial<UserPreferences> = {};
  if (typeof raw.displayName === "string") {
    out.displayName = raw.displayName.slice(0, 32);
  }
  if (typeof raw.walletAddress === "string") {
    out.walletAddress = raw.walletAddress.trim().slice(0, 64);
  }
  if (typeof raw.sharePosition === "boolean") {
    out.sharePosition = raw.sharePosition;
  }
  if (typeof raw.hidePositionSize === "boolean") {
    out.hidePositionSize = raw.hidePositionSize;
  }
  if (typeof raw.autoFollowMarket === "boolean") {
    out.autoFollowMarket = raw.autoFollowMarket;
  }
  if (typeof raw.autoPipOnClose === "boolean") {
    out.autoPipOnClose = raw.autoPipOnClose;
  }
  if (typeof raw.autoPipOnTabSwitch === "boolean") {
    out.autoPipOnTabSwitch = raw.autoPipOnTabSwitch;
  }
  return out;
}
