/**
 * Centralized Chrome extension storage keys and cross-surface numeric preference helpers.
 * Uses `chrome.storage.local` so extension trade sizing is never exposed to third-party
 * host-page `window.localStorage` (e.g. `phoenix.trade`) and stays synced across all views.
 */

export const STORAGE_PREFS_KEY = "calovan_prefs_v1";
export const STORAGE_INSTALL_KEY = "calovan_install_id_v1";
export const STORAGE_SESSION_STATE_KEY = "calovan_session_state_v1";
export const STORAGE_PIP_TRACKER_KEY = "calovan_pip_tracker_v1";
export const STORAGE_PASSKEY_CHALLENGES_KEY = "calovan_passkey_challenges_v1";
export const STORAGE_PERPS_AMOUNT_KEY = "calovan_intent_phoenix_usd_v1";
export const STORAGE_JUPITER_AMOUNT_KEY = "calovan_intent_jup_usd_v1";

export async function readStoredUsd(key: string, minValue = 0): Promise<number | null> {
  try {
    if (typeof chrome !== "undefined" && chrome.storage?.local) {
      const res = await chrome.storage.local.get(key);
      const raw = res[key];
      const val = typeof raw === "number" ? raw : typeof raw === "string" ? Number(raw) : NaN;
      if (Number.isFinite(val) && val > 0 && val >= minValue) return val;
    }
  } catch {
    // Non-fatal in non-extension harnesses
  }
  return null;
}

export function saveStoredUsd(key: string, value: number): void {
  if (!Number.isFinite(value) || value <= 0) return;
  try {
    if (typeof chrome !== "undefined" && chrome.storage?.local) {
      void chrome.storage.local.set({ [key]: value }).catch(() => {});
    }
  } catch {
    // Non-fatal in non-extension harnesses
  }
}
