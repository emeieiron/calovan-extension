export interface AutoPipCloseDecisionInput {
  autoPipOnClose: boolean;
  inRoom: boolean;
  isWindowClosing: boolean;
  remainingPhoenixTabs: number;
  standalonePipOpen: boolean;
}

export interface AutoPipTabSwitchDecisionInput {
  autoPipOnTabSwitch: boolean;
  inRoom: boolean;
  leftPhoenixTab: boolean;
  enteredPhoenixTab: boolean;
  enteredExtensionPip: boolean;
  documentPipOpen: boolean;
  standalonePipOpen: boolean;
  dismissedForCurrentVisit: boolean;
}

export interface AnchorWindowRect {
  left?: number;
  top?: number;
  width?: number;
  height?: number;
}

export const PIP_MINI_WIDTH = 392;
export const PIP_MINI_HEIGHT = 138;
export const PIP_MINI_CALLOUT_HEIGHT = 188;
export const PIP_FULL_WIDTH = 412;
export const PIP_FULL_HEIGHT = 532;

/**
 * Determines whether closing the last phoenix.trade tab should automatically snap into
 * Calovan's Compact Mini-Strip PiP. Strictly gated to active Live Rooms so solo browsing
 * is never interrupted.
 */
export function shouldAutoSnapOnPhoenixClose(input: AutoPipCloseDecisionInput): boolean {
  if (!input.autoPipOnClose) return false;
  if (!input.inRoom) return false;
  if (input.isWindowClosing) return false;
  if (input.remainingPhoenixTabs > 0) return false;
  if (input.standalonePipOpen) return false;
  return true;
}

/**
 * Determines whether switching away from an active phoenix.trade tab to another tab
 * should automatically follow the user with Calovan's Compact Room Mini-Strip PiP.
 * Strictly gated to active Live Rooms (`inRoom === true`).
 */
export function shouldAutoSnapOnTabSwitch(input: AutoPipTabSwitchDecisionInput): boolean {
  if (!input.autoPipOnTabSwitch) return false;
  if (!input.inRoom) return false;
  if (!input.leftPhoenixTab) return false;
  if (input.enteredPhoenixTab) return false;
  if (input.enteredExtensionPip) return false;
  if (input.documentPipOpen || input.standalonePipOpen) return false;
  if (input.dismissedForCurrentVisit) return false;
  return true;
}

/**
 * Computes top-right docked coordinates for the standalone PiP popup relative to the
 * Chrome window the user was just trading in.
 */
export function computePipWindowBounds(
  anchor: AnchorWindowRect | null | undefined,
  width = PIP_MINI_WIDTH,
  height = PIP_MINI_HEIGHT,
): { left: number; top: number; width: number; height: number } {
  const winLeft = Number.isFinite(anchor?.left) ? Number(anchor!.left) : 0;
  const winTop = Number.isFinite(anchor?.top) ? Number(anchor!.top) : 0;
  const winWidth =
    Number.isFinite(anchor?.width) && Number(anchor!.width) > width ? Number(anchor!.width) : 1280;

  const left = Math.max(0, Math.round(winLeft + winWidth - width - 16));
  const top = Math.max(0, Math.round(winTop + 72));
  return { left, top, width, height };
}
