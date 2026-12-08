import type { VoiceStateSnapshot } from "../shared/roomTypes";

export interface VoiceErrorLike {
  code?: string;
  name?: string;
  message?: string;
  reason?: string;
}

export const MIC_PERMISSION_ENDED_MESSAGE =
  'Microphone access ended. Click the mic and choose "Allow while visiting" to keep voice active.';

export const MIC_PERMISSION_REQUIRED_MESSAGE =
  'Allow microphone access ("Allow while visiting") in the opened tab to speak.';

export const MIC_PERMISSION_CLICK_TO_ALLOW_MESSAGE =
  'Microphone permission is required. Click the mic and choose "Allow while visiting" to speak.';

export const MIC_NO_DEVICE_MESSAGE = "No microphone found. Connect a microphone and try again.";

export const MIC_IN_USE_MESSAGE =
  "Microphone could not start. Check if another app is using it and try again.";

const LOCAL_MEDIA_DOM_ERROR_NAMES = new Set([
  "NotAllowedError",
  "PermissionDeniedError",
  "NotFoundError",
  "DevicesNotFoundError",
  "NotReadableError",
  "TrackStartError",
  "OverconstrainedError",
  "AbortError",
]);

function combinedErrorText(err: VoiceErrorLike | null | undefined): string {
  if (!err) return "";
  return `${err.message ?? ""} ${err.reason ?? ""}`.trim();
}

/**
 * Classifies RealtimeKit `16xx` local media errors and WebRTC `getUserMedia` DOMExceptions
 * so a local microphone permission revocation or device issue does not tear down an active
 * room audio connection (`status: "CONNECTED"` remains intact for hearing teammates).
 */
export function isRealtimeLocalMediaError(err: VoiceErrorLike | null | undefined): boolean {
  if (!err) return false;
  if (typeof err.code === "string" && /^16\d\d$/.test(err.code.trim())) {
    return true;
  }
  if (typeof err.name === "string" && LOCAL_MEDIA_DOM_ERROR_NAMES.has(err.name)) {
    return true;
  }
  const text = combinedErrorText(err);
  if (!text) return false;
  return /\[?ERR16\d\d\]?|\{Media\}|NotAllowedError|PermissionDeniedError|Permission denied|Permission dismissed|Requested device not found|audio track/i.test(
    text,
  );
}

export function isMicPermissionError(err: VoiceErrorLike | null | undefined): boolean {
  if (!err) return false;
  if (err.name === "NotAllowedError" || err.name === "PermissionDeniedError") {
    return true;
  }
  const text = combinedErrorText(err);
  return /NotAllowedError|PermissionDeniedError|Permission denied|Permission dismissed|permission.*denied/i.test(
    text,
  );
}

export function isMicNotFoundError(err: VoiceErrorLike | null | undefined): boolean {
  if (!err) return false;
  if (err.code === "1606" || err.name === "NotFoundError" || err.name === "DevicesNotFoundError") {
    return true;
  }
  const text = combinedErrorText(err);
  return /NotFoundError|DevicesNotFoundError|Requested device not found|no.*microphone|no.*audio.*device/i.test(
    text,
  );
}

export function formatVoiceErrorMessage(
  err: VoiceErrorLike | null | undefined,
  options: { wasUnmuted?: boolean; isLocalMedia?: boolean } = {},
): string {
  if (isMicNotFoundError(err)) {
    return MIC_NO_DEVICE_MESSAGE;
  }
  if (isMicPermissionError(err)) {
    return options.wasUnmuted
      ? MIC_PERMISSION_ENDED_MESSAGE
      : MIC_PERMISSION_CLICK_TO_ALLOW_MESSAGE;
  }
  if (err?.name === "NotReadableError" || err?.name === "TrackStartError") {
    return MIC_IN_USE_MESSAGE;
  }
  const isLocal = options.isLocalMedia ?? isRealtimeLocalMediaError(err);
  if (isLocal) {
    return options.wasUnmuted
      ? MIC_PERMISSION_ENDED_MESSAGE
      : "Could not enable microphone. Check Chrome microphone permission and try again.";
  }
  const raw = (err?.message ?? "").replace(/^\[ERR\d+\]:\s*(\{[^}]+\}\s*)?/i, "").trim();
  return raw || "Room audio disconnected.";
}

/**
 * Removes a muted/disconnected participant from `unmutedParticipantIds` and clears
 * `activeSpeakerId` only when it matches that participant (never wiping another speaker).
 */
export function clearParticipantSpeaking(
  prev: VoiceStateSnapshot,
  participantId: string | null | undefined,
): VoiceStateSnapshot {
  if (!participantId) return prev;
  const clearSpeaker = prev.activeSpeakerId === participantId;
  const hadUnmuted = prev.unmutedParticipantIds.includes(participantId);
  if (!clearSpeaker && !hadUnmuted) return prev;
  return {
    ...prev,
    activeSpeakerId: clearSpeaker ? null : prev.activeSpeakerId,
    unmutedParticipantIds: hadUnmuted
      ? prev.unmutedParticipantIds.filter((id) => id !== participantId)
      : prev.unmutedParticipantIds,
  };
}

/**
 * Clears a sticky `activeSpeakerId` whenever we know that participant is currently muted.
 */
export function pruneMutedActiveSpeaker(
  activeSpeakerId: string | null,
  mutedParticipantIds: ReadonlySet<string>,
): string | null {
  if (!activeSpeakerId) return null;
  return mutedParticipantIds.has(activeSpeakerId) ? null : activeSpeakerId;
}

/**
 * Computes the next voice snapshot when RealtimeKit reports an error.
 * Local media errors while joined keep `status: "CONNECTED"` so remote teammates remain audible
 * and re-clicking the mic reuses the existing room without dropping audio.
 */
export function reduceVoiceOnError(
  prev: VoiceStateSnapshot,
  params: {
    err: VoiceErrorLike | null | undefined;
    selfId: string | null;
    roomJoined: boolean;
  },
): VoiceStateSnapshot {
  const localMedia = isRealtimeLocalMediaError(params.err);
  if (localMedia && params.roomJoined) {
    const wasUnmuted =
      !prev.micMuted ||
      Boolean(params.selfId && prev.unmutedParticipantIds.includes(params.selfId)) ||
      prev.error === MIC_PERMISSION_ENDED_MESSAGE;
    const cleared = clearParticipantSpeaking(prev, params.selfId);
    return {
      ...cleared,
      status: "CONNECTED",
      micMuted: true,
      error: formatVoiceErrorMessage(params.err, { wasUnmuted, isLocalMedia: true }),
    };
  }

  return {
    ...prev,
    status: "ERROR",
    micMuted: true,
    activeSpeakerId: null,
    unmutedParticipantIds: [],
    error: formatVoiceErrorMessage(params.err, { isLocalMedia: false }),
  };
}
