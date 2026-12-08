import RealtimeKitClient, { type RTKParticipant } from "@cloudflare/realtimekit";
import type { VoiceStateSnapshot } from "../shared/roomTypes";
import {
  clearParticipantSpeaking,
  formatVoiceErrorMessage,
  isMicPermissionError,
  isRealtimeLocalMediaError,
  MIC_PERMISSION_ENDED_MESSAGE,
  MIC_PERMISSION_REQUIRED_MESSAGE,
  pruneMutedActiveSpeaker,
  reduceVoiceOnError,
  type VoiceErrorLike,
} from "./voicePolicy";

export interface VoiceClientCallbacks {
  onStateChange: (state: VoiceStateSnapshot) => void;
  onNeedsMicPermission: () => void;
}

export class RealtimeVoiceClient {
  private meeting: RealtimeKitClient | null = null;
  private audioElements = new Map<string, HTMLAudioElement>();
  private generation = 0;
  private selfAudioTrack: MediaStreamTrack | null = null;
  private onSelfTrackEnded: (() => void) | null = null;
  private isAttemptingUnmute = false;
  private unmuteAttemptError: VoiceErrorLike | null = null;
  private state: VoiceStateSnapshot = {
    status: "IDLE",
    micMuted: true,
    error: null,
    activeSpeakerId: null,
    unmutedParticipantIds: [],
  };

  constructor(private readonly callbacks: VoiceClientCallbacks) {}

  getState(): VoiceStateSnapshot {
    return {
      ...this.state,
      unmutedParticipantIds: [...this.state.unmutedParticipantIds],
    };
  }

  private emit(patch: Partial<VoiceStateSnapshot>): void {
    this.state = { ...this.state, ...patch };
    this.callbacks.onStateChange(this.getState());
  }

  private resolveExternalId(p: { customParticipantId?: string; id?: string }): string {
    const custom = p.customParticipantId?.trim();
    return custom || p.id || "";
  }

  private getSelfId(): string | null {
    return this.meeting ? this.resolveExternalId(this.meeting.self) || null : null;
  }

  private isSelfAudioLive(m: RealtimeKitClient): boolean {
    if (!m.self.audioEnabled) return false;
    const track = m.self.audioTrack;
    return !track || track.readyState === "live";
  }

  private detachSelfTrackListener(): void {
    if (this.selfAudioTrack && this.onSelfTrackEnded) {
      this.selfAudioTrack.removeEventListener("ended", this.onSelfTrackEnded);
    }
    this.selfAudioTrack = null;
    this.onSelfTrackEnded = null;
  }

  private syncSelfTrackListener(track: MediaStreamTrack | null | undefined, gen: number): void {
    if (track && track === this.selfAudioTrack) return;
    this.detachSelfTrackListener();
    if (!track || track.readyState === "ended") return;

    const handler = () => {
      if (gen !== this.generation) return;
      this.detachSelfTrackListener();
      const m = this.meeting;
      if (m && this.isSelfAudioLive(m)) {
        this.syncSelfTrackListener(m.self.audioTrack, gen);
        return;
      }
      const wasUnmuted = !this.state.micMuted;
      const cleared = clearParticipantSpeaking(this.state, this.getSelfId());
      this.emit({
        ...cleared,
        micMuted: true,
        ...(wasUnmuted && !this.state.error ? { error: MIC_PERMISSION_ENDED_MESSAGE } : {}),
      });
    };

    this.selfAudioTrack = track;
    this.onSelfTrackEnded = handler;
    track.addEventListener("ended", handler, { once: true });
  }

  private refreshUnmuted(): void {
    const m = this.meeting;
    if (!m) {
      this.emit({
        micMuted: true,
        activeSpeakerId: null,
        unmutedParticipantIds: [],
      });
      return;
    }

    const unmutedIds = new Set<string>();
    const mutedIds = new Set<string>();
    const selfId = this.resolveExternalId(m.self);
    const selfLive = this.isSelfAudioLive(m);

    if (selfId) {
      if (selfLive) {
        unmutedIds.add(selfId);
      } else {
        mutedIds.add(selfId);
      }
    }

    for (const remote of m.participants.joined.toArray()) {
      const rid = this.resolveExternalId(remote);
      if (!rid) continue;
      if (remote.audioEnabled) {
        unmutedIds.add(rid);
      } else {
        mutedIds.add(rid);
      }
    }

    this.emit({
      micMuted: !selfLive,
      activeSpeakerId: pruneMutedActiveSpeaker(this.state.activeSpeakerId, mutedIds),
      unmutedParticipantIds: Array.from(unmutedIds),
    });
  }

  private attachRemoteAudio(participant: RTKParticipant): void {
    const key = participant.id;
    const track = participant.audioTrack;
    if (!participant.audioEnabled || !track) {
      this.detachRemoteAudio(key);
      return;
    }
    let audioEl = this.audioElements.get(key);
    if (!audioEl) {
      audioEl = document.createElement("audio");
      audioEl.autoplay = true;
      audioEl.setAttribute("playsinline", "true");
      audioEl.style.display = "none";
      document.body.appendChild(audioEl);
      this.audioElements.set(key, audioEl);
    }
    const stream = new MediaStream([track]);
    audioEl.srcObject = stream;
    void audioEl.play().catch(() => {
      // Autoplay policies rarely trigger in extension offscreen documents with AUDIO_PLAYBACK reason
    });
  }

  private detachRemoteAudio(participantId: string): void {
    const el = this.audioElements.get(participantId);
    if (!el) return;
    el.pause();
    el.srcObject = null;
    el.remove();
    this.audioElements.delete(participantId);
  }

  private clearAllRemoteAudio(): void {
    for (const key of Array.from(this.audioElements.keys())) {
      this.detachRemoteAudio(key);
    }
  }

  async connect(authToken: string, startMuted = true): Promise<void> {
    const gen = ++this.generation;
    await this.cleanupMeeting();
    if (gen !== this.generation) return;

    this.emit({
      status: "CONNECTING",
      micMuted: true,
      error: null,
      activeSpeakerId: null,
      unmutedParticipantIds: [],
    });

    try {
      const meeting = await RealtimeKitClient.init({
        authToken,
        defaults: {
          audio: false,
          video: false,
        },
        onError: (err) => {
          if (gen !== this.generation) return;
          if (this.isAttemptingUnmute && isRealtimeLocalMediaError(err)) {
            this.unmuteAttemptError = err;
            return;
          }
          const next = reduceVoiceOnError(this.state, {
            err,
            selfId: this.getSelfId(),
            roomJoined: Boolean(this.meeting?.self.roomJoined),
          });
          if (next.micMuted) {
            this.detachSelfTrackListener();
          }
          this.emit(next);
        },
      });

      if (gen !== this.generation) {
        await meeting.leave().catch(() => {});
        return;
      }

      this.meeting = meeting;

      meeting.self.on("audioUpdate", ({ audioEnabled, audioTrack }) => {
        if (gen !== this.generation) return;
        if (audioEnabled) {
          this.syncSelfTrackListener(audioTrack ?? meeting.self.audioTrack, gen);
        } else {
          this.detachSelfTrackListener();
        }
        this.refreshUnmuted();
      });

      meeting.self.on("mediaPermissionError", ({ message, kind }) => {
        if (gen !== this.generation || kind !== "audio") return;
        const syntheticErr: VoiceErrorLike =
          message === "NO_DEVICES_AVAILABLE"
            ? { name: "NotFoundError", message }
            : message === "COULD_NOT_START"
              ? { name: "NotReadableError", message }
              : { name: "NotAllowedError", message };
        if (this.isAttemptingUnmute) {
          this.unmuteAttemptError = syntheticErr;
          return;
        }
        const next = reduceVoiceOnError(this.state, {
          err: syntheticErr,
          selfId: this.getSelfId(),
          roomJoined: Boolean(meeting.self.roomJoined),
        });
        this.detachSelfTrackListener();
        this.emit(next);
      });

      meeting.self.on("roomLeft", () => {
        if (gen !== this.generation) return;
        this.detachSelfTrackListener();
        this.clearAllRemoteAudio();
        this.emit({
          status: "IDLE",
          micMuted: true,
          activeSpeakerId: null,
          unmutedParticipantIds: [],
        });
      });

      meeting.participants.joined.on("participantJoined", (p) => {
        if (gen !== this.generation) return;
        this.attachRemoteAudio(p);
        this.refreshUnmuted();
      });

      meeting.participants.joined.on("participantLeft", (p) => {
        if (gen !== this.generation) return;
        this.detachRemoteAudio(p.id);
        const leftExtId = this.resolveExternalId(p);
        if (this.state.activeSpeakerId && this.state.activeSpeakerId === leftExtId) {
          this.emit({ activeSpeakerId: null });
        }
        this.refreshUnmuted();
      });

      meeting.participants.joined.on("audioUpdate", (p) => {
        if (gen !== this.generation) return;
        this.attachRemoteAudio(p);
        this.refreshUnmuted();
      });

      meeting.participants.on("activeSpeaker", ({ peerId }) => {
        if (gen !== this.generation) return;
        if (!peerId) {
          this.emit({ activeSpeakerId: null });
          return;
        }
        if (peerId === meeting.self.id) {
          if (!this.isSelfAudioLive(meeting)) return;
          this.emit({ activeSpeakerId: this.resolveExternalId(meeting.self) || null });
          return;
        }
        const remote = meeting.participants.joined.get(peerId);
        if (remote && !remote.audioEnabled) return;
        this.emit({
          activeSpeakerId: remote ? this.resolveExternalId(remote) : peerId,
        });
      });

      await meeting.join();
      if (gen !== this.generation) {
        await meeting.leave().catch(() => {});
        return;
      }

      // Attach any already-speaking remote participants
      for (const remote of meeting.participants.joined.toArray()) {
        this.attachRemoteAudio(remote);
      }

      this.emit({ status: "CONNECTED", error: null });
      this.refreshUnmuted();

      if (!startMuted) {
        await this.setMuted(false);
      }
    } catch (err) {
      if (gen !== this.generation) return;
      this.detachSelfTrackListener();
      this.emit({
        status: "ERROR",
        micMuted: true,
        activeSpeakerId: null,
        unmutedParticipantIds: [],
        error: formatVoiceErrorMessage(err as VoiceErrorLike, { isLocalMedia: false }),
      });
    }
  }

  async setMuted(muted: boolean): Promise<void> {
    const m = this.meeting;
    if (muted) {
      // Detach ended listener BEFORE stopping track so intentional mute never reports revocation
      this.detachSelfTrackListener();
      if (m) {
        try {
          await m.self.disableAudio();
        } catch (err) {
          this.emit({
            error: err instanceof Error ? err.message : "Could not mute microphone.",
          });
        }
      }
      const cleared = clearParticipantSpeaking(this.state, this.getSelfId());
      this.emit({ ...cleared, micMuted: true });
      if (m) {
        this.refreshUnmuted();
      }
      return;
    }

    // Check mic permission before unmuting inside an offscreen document
    try {
      if (navigator.permissions?.query) {
        const perm = await navigator.permissions.query({
          name: "microphone" as PermissionName,
        });
        if (perm.state !== "granted") {
          const cleared = clearParticipantSpeaking(this.state, this.getSelfId());
          this.emit({
            ...cleared,
            micMuted: true,
            error: MIC_PERMISSION_REQUIRED_MESSAGE,
          });
          this.callbacks.onNeedsMicPermission();
          return;
        }
      }
    } catch {
      // Fallback: attempt enableAudio directly and probe getUserMedia if audio stays disabled
    }

    if (!m || this.state.status !== "CONNECTED") {
      this.emit({ micMuted: true, error: "Voice is still connecting…" });
      return;
    }

    const gen = this.generation;
    this.isAttemptingUnmute = true;
    this.unmuteAttemptError = null;
    try {
      try {
        await m.self.enableAudio();
      } catch (err) {
        this.unmuteAttemptError = err as VoiceErrorLike;
      }

      if (gen !== this.generation) return;

      // RealtimeKit's LocalMediaHandler.enableAudio() swallows getUserMedia failures internally
      // and can also stall on a dead _mediaTrack after Chrome revokes a one-time grant.
      // Verify actual track state instead of blindly assuming enableAudio() succeeded.
      if (!this.isSelfAudioLive(m)) {
        try {
          const probe = await navigator.mediaDevices.getUserMedia({ audio: true });
          for (const track of probe.getTracks()) track.stop();
        } catch (probeErr) {
          if (gen !== this.generation) return;
          const cleared = clearParticipantSpeaking(this.state, this.getSelfId());
          if (isMicPermissionError(probeErr as VoiceErrorLike)) {
            this.emit({
              ...cleared,
              micMuted: true,
              error: MIC_PERMISSION_REQUIRED_MESSAGE,
            });
            this.callbacks.onNeedsMicPermission();
            return;
          }
          this.emit({
            ...cleared,
            micMuted: true,
            error: formatVoiceErrorMessage(probeErr as VoiceErrorLike, { isLocalMedia: true }),
          });
          return;
        }

        if (gen !== this.generation) return;

        // Permission is granted and a mic exists: clear any stale/ended track and re-acquire
        // a clean RealtimeKit-owned non-custom track via setupTracks({ audio: true }).
        try {
          await m.self.setupTracks({ audio: true });
        } catch (setupErr) {
          this.unmuteAttemptError = setupErr as VoiceErrorLike;
        }
      }

      if (gen !== this.generation) return;

      if (this.isSelfAudioLive(m)) {
        this.syncSelfTrackListener(m.self.audioTrack, gen);
        this.emit({ micMuted: false, error: null });
        this.refreshUnmuted();
      } else {
        const cleared = clearParticipantSpeaking(this.state, this.getSelfId());
        if (isMicPermissionError(this.unmuteAttemptError)) {
          this.emit({
            ...cleared,
            micMuted: true,
            error: MIC_PERMISSION_REQUIRED_MESSAGE,
          });
          this.callbacks.onNeedsMicPermission();
          return;
        }
        this.emit({
          ...cleared,
          micMuted: true,
          error: formatVoiceErrorMessage(this.unmuteAttemptError, { isLocalMedia: true }),
        });
      }
    } finally {
      this.isAttemptingUnmute = false;
      this.unmuteAttemptError = null;
    }
  }

  async disconnect(): Promise<void> {
    this.generation++;
    await this.cleanupMeeting();
    this.emit({
      status: "IDLE",
      micMuted: true,
      error: null,
      activeSpeakerId: null,
      unmutedParticipantIds: [],
    });
  }

  private async cleanupMeeting(): Promise<void> {
    const active = this.meeting;
    this.meeting = null;
    this.isAttemptingUnmute = false;
    this.unmuteAttemptError = null;
    this.detachSelfTrackListener();
    this.clearAllRemoteAudio();
    if (!active) return;
    try {
      await Promise.race([
        active.leave(),
        new Promise<void>((resolve) => window.setTimeout(resolve, 1_500)),
      ]);
    } catch {
      // Best-effort leave
    }
  }
}
