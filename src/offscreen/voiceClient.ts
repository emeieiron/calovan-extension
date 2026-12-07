import RealtimeKitClient, { type RTKParticipant } from "@cloudflare/realtimekit";
import type { VoiceStateSnapshot } from "../shared/roomTypes";

export interface VoiceClientCallbacks {
  onStateChange: (state: VoiceStateSnapshot) => void;
  onNeedsMicPermission: () => void;
}

export class RealtimeVoiceClient {
  private meeting: RealtimeKitClient | null = null;
  private audioElements = new Map<string, HTMLAudioElement>();
  private generation = 0;
  private state: VoiceStateSnapshot = {
    status: "IDLE",
    micMuted: true,
    error: null,
    activeSpeakerId: null,
    unmutedParticipantIds: [],
  };

  constructor(private readonly callbacks: VoiceClientCallbacks) {}

  private emit(patch: Partial<VoiceStateSnapshot>): void {
    this.state = { ...this.state, ...patch };
    this.callbacks.onStateChange(this.state);
  }

  private resolveExternalId(p: { customParticipantId?: string; id?: string }): string {
    const custom = p.customParticipantId?.trim();
    return custom || p.id || "";
  }

  private refreshUnmuted(): void {
    const m = this.meeting;
    if (!m) {
      this.emit({ unmutedParticipantIds: [] });
      return;
    }
    const ids = new Set<string>();
    if (m.self.audioEnabled) {
      const selfId = this.resolveExternalId(m.self);
      if (selfId) ids.add(selfId);
    }
    for (const remote of m.participants.joined.toArray()) {
      if (remote.audioEnabled) {
        const rid = this.resolveExternalId(remote);
        if (rid) ids.add(rid);
      }
    }
    this.emit({
      micMuted: !m.self.audioEnabled,
      unmutedParticipantIds: Array.from(ids),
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
          this.emit({
            status: "ERROR",
            micMuted: true,
            error: err?.message || "Room audio disconnected.",
          });
        },
      });

      if (gen !== this.generation) {
        await meeting.leave().catch(() => {});
        return;
      }

      this.meeting = meeting;

      meeting.self.on("audioUpdate", ({ audioEnabled }) => {
        if (gen !== this.generation) return;
        this.emit({ micMuted: !audioEnabled });
        this.refreshUnmuted();
      });

      meeting.self.on("roomLeft", () => {
        if (gen !== this.generation) return;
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
          this.emit({ activeSpeakerId: this.resolveExternalId(meeting.self) || null });
          return;
        }
        const remote = meeting.participants.joined.get(peerId);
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
      const msg = err instanceof Error ? err.message : "Room audio could not connect.";
      this.emit({ status: "ERROR", micMuted: true, error: msg });
    }
  }

  async setMuted(muted: boolean): Promise<void> {
    const m = this.meeting;
    if (muted) {
      if (m) {
        try {
          await m.self.disableAudio();
        } catch (err) {
          this.emit({
            error: err instanceof Error ? err.message : "Could not mute microphone.",
          });
        }
      }
      this.emit({ micMuted: true });
      this.refreshUnmuted();
      return;
    }

    // Check mic permission before unmuting inside an offscreen document
    try {
      if (navigator.permissions?.query) {
        const perm = await navigator.permissions.query({
          name: "microphone" as PermissionName,
        });
        if (perm.state !== "granted") {
          this.callbacks.onNeedsMicPermission();
          return;
        }
      }
    } catch {
      // Fallback: attempt enableAudio directly and trigger helper if NotAllowedError
    }

    if (!m || this.state.status !== "CONNECTED") {
      this.emit({ error: "Voice is still connecting…" });
      return;
    }

    try {
      await m.self.enableAudio();
      this.emit({ micMuted: false, error: null });
      this.refreshUnmuted();
    } catch (err) {
      const name = err instanceof DOMException ? err.name : "";
      if (name === "NotAllowedError" || name === "PermissionDeniedError") {
        this.callbacks.onNeedsMicPermission();
        return;
      }
      this.emit({
        micMuted: true,
        error: err instanceof Error ? err.message : "Could not enable microphone.",
      });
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
