import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearParticipantSpeaking,
  formatVoiceErrorMessage,
  isMicNotFoundError,
  isMicPermissionError,
  isRealtimeLocalMediaError,
  MIC_IN_USE_MESSAGE,
  MIC_NO_DEVICE_MESSAGE,
  MIC_PERMISSION_CLICK_TO_ALLOW_MESSAGE,
  MIC_PERMISSION_ENDED_MESSAGE,
  MIC_PERMISSION_REQUIRED_MESSAGE,
  pruneMutedActiveSpeaker,
  reduceVoiceOnError,
} from "../src/offscreen/voicePolicy";
import type { VoiceStateSnapshot } from "../src/shared/roomTypes";

// --- Mocked RealtimeKit harness for end-to-end RealtimeVoiceClient lifecycle tests ---
type Listener = (...args: any[]) => void;

class FakeEmitter {
  private map = new Map<string, Set<Listener>>();
  on(event: string, fn: Listener) {
    let set = this.map.get(event);
    if (!set) {
      set = new Set();
      this.map.set(event, set);
    }
    set.add(fn);
  }
  emit(event: string, ...args: any[]) {
    for (const fn of this.map.get(event) ?? []) {
      fn(...args);
    }
  }
}

class FakeAudioTrack {
  readyState: MediaStreamTrackState = "live";
  enabled = true;
  private listeners = new Map<string, Set<() => void>>();

  addEventListener(type: string, fn: () => void) {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }

  removeEventListener(type: string, fn: () => void) {
    this.listeners.get(type)?.delete(fn);
  }

  stop() {
    this.readyState = "ended";
  }

  /** Simulates Chrome revoking a one-time mic permission (external track termination). */
  simulateBrowserRevoke() {
    this.readyState = "ended";
    this.enabled = false;
    for (const fn of Array.from(this.listeners.get("ended") ?? [])) {
      fn();
    }
  }
}

interface MockMeetingControl {
  onError?: (err: any) => void;
  self: FakeEmitter & {
    id: string;
    customParticipantId: string;
    roomJoined: boolean;
    audioEnabled: boolean;
    audioTrack: FakeAudioTrack | null;
    enableAudio: ReturnType<typeof vi.fn>;
    disableAudio: ReturnType<typeof vi.fn>;
    setupTracks: ReturnType<typeof vi.fn>;
  };
  joinedPeers: Map<
    string,
    { id: string; customParticipantId: string; audioEnabled: boolean; audioTrack: null }
  >;
  joinedEmitter: FakeEmitter & {
    toArray: () => any[];
    get: (id: string) => any;
  };
  participantsEmitter: FakeEmitter & {
    joined: FakeEmitter & { toArray: () => any[]; get: (id: string) => any };
  };
  join: ReturnType<typeof vi.fn>;
  leave: ReturnType<typeof vi.fn>;
}

let activeMockMeeting: MockMeetingControl | null = null;

vi.mock("@cloudflare/realtimekit", () => ({
  default: {
    init: vi.fn(async (opts: { onError?: (err: any) => void }) => {
      if (!activeMockMeeting) {
        throw new Error("Mock meeting not configured");
      }
      activeMockMeeting.onError = opts.onError;
      return {
        self: activeMockMeeting.self,
        participants: activeMockMeeting.participantsEmitter,
        join: activeMockMeeting.join,
        leave: activeMockMeeting.leave,
      };
    }),
  },
}));

import { RealtimeVoiceClient } from "../src/offscreen/voiceClient";

function createMockMeeting(): MockMeetingControl {
  const joinedPeers = new Map<
    string,
    { id: string; customParticipantId: string; audioEnabled: boolean; audioTrack: null }
  >();
  const joinedEmitter = Object.assign(new FakeEmitter(), {
    toArray: () => Array.from(joinedPeers.values()),
    get: (id: string) => joinedPeers.get(id),
  });
  const participantsEmitter = Object.assign(new FakeEmitter(), {
    joined: joinedEmitter,
  });

  const selfEmitter = new FakeEmitter();
  const self = Object.assign(selfEmitter, {
    id: "rtk-self-peer",
    customParticipantId: "trader-self:1111",
    roomJoined: false,
    audioEnabled: false,
    audioTrack: null as FakeAudioTrack | null,
    enableAudio: vi.fn(async () => {
      const track = new FakeAudioTrack();
      self.audioTrack = track;
      self.audioEnabled = true;
      self.emit("audioUpdate", { audioEnabled: true, audioTrack: track });
    }),
    disableAudio: vi.fn(async () => {
      self.audioTrack?.stop();
      self.audioEnabled = false;
      self.emit("audioUpdate", { audioEnabled: false, audioTrack: self.audioTrack });
    }),
    setupTracks: vi.fn(async (opts?: { audio?: boolean }) => {
      self.audioTrack = null;
      self.audioEnabled = false;
      if (opts?.audio) {
        const fresh = new FakeAudioTrack();
        self.audioTrack = fresh;
        self.audioEnabled = true;
        self.emit("audioUpdate", { audioEnabled: true, audioTrack: fresh });
      }
    }),
  });

  const meeting: MockMeetingControl = {
    self,
    joinedPeers,
    joinedEmitter,
    participantsEmitter,
    join: vi.fn(async () => {
      self.roomJoined = true;
    }),
    leave: vi.fn(async () => {
      self.roomJoined = false;
    }),
  };
  activeMockMeeting = meeting;
  return meeting;
}

describe("voicePolicy", () => {
  it("distinguishes RealtimeKit 16xx local media errors from fatal connection errors", () => {
    expect(
      isRealtimeLocalMediaError({
        code: "1601",
        message: "[ERR1601]: {Media} Failed to get audio track. Reason: NotAllowedError",
      }),
    ).toBe(true);
    expect(isRealtimeLocalMediaError({ code: "1606", message: "No mic found" })).toBe(true);
    expect(isRealtimeLocalMediaError({ code: "1611", message: "Unmute failed" })).toBe(true);
    expect(
      isRealtimeLocalMediaError({ name: "NotAllowedError", message: "Permission denied" }),
    ).toBe(true);
    expect(isRealtimeLocalMediaError({ name: "NotFoundError", message: "Device not found" })).toBe(
      true,
    );

    // Fatal room/network errors must NOT be classified as local media errors
    expect(isRealtimeLocalMediaError({ code: "0004", message: "Room connection lost" })).toBe(
      false,
    );
    expect(isRealtimeLocalMediaError({ code: "0404", message: "Meeting ended" })).toBe(false);
    expect(isRealtimeLocalMediaError({ message: "WebSocket closed" })).toBe(false);
    expect(isRealtimeLocalMediaError(null)).toBe(false);
  });

  it("identifies permission errors vs missing device errors and formats user-friendly copy", () => {
    const err1601 = {
      code: "1601",
      message:
        "[ERR1601]: {Media} Failed to get audio track. Reason: NotAllowedError: Permission denied",
    };
    expect(isMicPermissionError(err1601)).toBe(true);
    expect(formatVoiceErrorMessage(err1601, { wasUnmuted: true })).toBe(
      MIC_PERMISSION_ENDED_MESSAGE,
    );
    expect(formatVoiceErrorMessage(err1601, { wasUnmuted: false })).toBe(
      MIC_PERMISSION_CLICK_TO_ALLOW_MESSAGE,
    );

    const err1606 = { code: "1606", message: "Requested device not found" };
    expect(isMicNotFoundError(err1606)).toBe(true);
    expect(formatVoiceErrorMessage(err1606)).toBe(MIC_NO_DEVICE_MESSAGE);

    expect(formatVoiceErrorMessage({ name: "NotReadableError", message: "Device in use" })).toBe(
      MIC_IN_USE_MESSAGE,
    );

    expect(
      formatVoiceErrorMessage(
        { code: "0404", message: "[ERR0404]: {Room} Session expired" },
        { isLocalMedia: false },
      ),
    ).toBe("Session expired");
  });

  it("keeps status CONNECTED and clears only self speaking indicator on local media error while joined", () => {
    const base: VoiceStateSnapshot = {
      status: "CONNECTED",
      micMuted: false,
      error: null,
      activeSpeakerId: "self-1",
      unmutedParticipantIds: ["self-1", "peer-2"],
    };

    const next = reduceVoiceOnError(base, {
      err: {
        code: "1601",
        message: "[ERR1601]: {Media} Failed to get audio track. NotAllowedError",
      },
      selfId: "self-1",
      roomJoined: true,
    });

    expect(next).toEqual({
      status: "CONNECTED",
      micMuted: true,
      error: MIC_PERMISSION_ENDED_MESSAGE,
      activeSpeakerId: null,
      unmutedParticipantIds: ["peer-2"],
    });
  });

  it("preserves remote teammate activeSpeakerId when self suffers a local media error", () => {
    const base: VoiceStateSnapshot = {
      status: "CONNECTED",
      micMuted: false,
      error: null,
      activeSpeakerId: "peer-2",
      unmutedParticipantIds: ["self-1", "peer-2"],
    };

    const next = reduceVoiceOnError(base, {
      err: { code: "1601", message: "NotAllowedError" },
      selfId: "self-1",
      roomJoined: true,
    });

    expect(next.status).toBe("CONNECTED");
    expect(next.micMuted).toBe(true);
    expect(next.activeSpeakerId).toBe("peer-2");
    expect(next.unmutedParticipantIds).toEqual(["peer-2"]);
  });

  it("transitions to ERROR and wipes all speaking state on fatal errors or when not joined", () => {
    const base: VoiceStateSnapshot = {
      status: "CONNECTED",
      micMuted: false,
      error: null,
      activeSpeakerId: "peer-2",
      unmutedParticipantIds: ["self-1", "peer-2"],
    };

    const fatal = reduceVoiceOnError(base, {
      err: { code: "0004", message: "[ERR0004]: ICE connection failed" },
      selfId: "self-1",
      roomJoined: true,
    });
    expect(fatal).toEqual({
      status: "ERROR",
      micMuted: true,
      error: "ICE connection failed",
      activeSpeakerId: null,
      unmutedParticipantIds: [],
    });

    const notJoined = reduceVoiceOnError(base, {
      err: { code: "1601", message: "NotAllowedError" },
      selfId: "self-1",
      roomJoined: false,
    });
    expect(notJoined.status).toBe("ERROR");
    expect(notJoined.activeSpeakerId).toBeNull();
    expect(notJoined.unmutedParticipantIds).toEqual([]);
  });

  it("clearParticipantSpeaking and pruneMutedActiveSpeaker prevent stuck rings without touching other peers", () => {
    const base: VoiceStateSnapshot = {
      status: "CONNECTED",
      micMuted: false,
      error: null,
      activeSpeakerId: "peer-2",
      unmutedParticipantIds: ["self-1", "peer-2"],
    };

    // Clearing self removes self from unmuted list but leaves remote speaker intact
    const afterSelf = clearParticipantSpeaking(base, "self-1");
    expect(afterSelf.activeSpeakerId).toBe("peer-2");
    expect(afterSelf.unmutedParticipantIds).toEqual(["peer-2"]);

    // Clearing unknown peer returns same object reference
    expect(clearParticipantSpeaking(afterSelf, "unknown")).toBe(afterSelf);

    // Pruning muted active speaker clears ring for muted peer, keeps unmuted peer
    expect(pruneMutedActiveSpeaker("peer-2", new Set(["self-1"]))).toBe("peer-2");
    expect(pruneMutedActiveSpeaker("peer-2", new Set(["self-1", "peer-2"]))).toBeNull();
    expect(pruneMutedActiveSpeaker(null, new Set(["self-1"]))).toBeNull();
  });
});

describe("RealtimeVoiceClient (Chrome Allow-this-time revocation & recovery)", () => {
  const originalPermissions = navigator.permissions;
  const originalMediaDevices = navigator.mediaDevices;

  let permState: PermissionState = "granted";
  let getUserMediaMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    permState = "granted";
    getUserMediaMock = vi.fn(async () => ({
      getTracks: () => [{ stop: vi.fn() }],
    }));

    Object.defineProperty(navigator, "permissions", {
      configurable: true,
      value: {
        query: vi.fn(async () => ({ state: permState })),
      },
    });
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: {
        getUserMedia: getUserMediaMock,
      },
    });
  });

  afterEach(() => {
    activeMockMeeting = null;
    Object.defineProperty(navigator, "permissions", {
      configurable: true,
      value: originalPermissions,
    });
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: originalMediaDevices,
    });
    vi.clearAllMocks();
  });

  it("clears the green speaking ring, stays CONNECTED, and re-prompts after one-time permission revocation", async () => {
    const meeting = createMockMeeting();
    const states: VoiceStateSnapshot[] = [];
    const onNeedsMicPermission = vi.fn();

    const client = new RealtimeVoiceClient({
      onStateChange: (s) => states.push(s),
      onNeedsMicPermission,
    });

    await client.connect("token-1", true);
    expect(client.getState().status).toBe("CONNECTED");
    expect(client.getState().micMuted).toBe(true);

    // 1. User unmutes while one-time permission is temporarily active
    await client.setMuted(false);
    expect(client.getState().micMuted).toBe(false);
    expect(client.getState().error).toBeNull();

    // RealtimeKit marks self as active speaker (green ring ON)
    meeting.participantsEmitter.emit("activeSpeaker", { peerId: meeting.self.id });
    expect(client.getState().activeSpeakerId).toBe("trader-self:1111");

    // 2. mic-permission.html closes -> Chrome revokes "Allow this time" grant:
    //    track ends AND RealtimeKit's onTrackEnded fails with ERR1601 NotAllowedError
    permState = "prompt";
    meeting.self.audioEnabled = false;
    meeting.self.audioTrack?.simulateBrowserRevoke();
    meeting.onError?.({
      code: "1601",
      message: "[ERR1601]: {Media} Failed to get audio track. NotAllowedError: Permission denied",
    });

    // Must stay CONNECTED (remote audio unaffected), mic muted, green ring GONE, clear error shown
    const afterRevoke = client.getState();
    expect(afterRevoke.status).toBe("CONNECTED");
    expect(afterRevoke.micMuted).toBe(true);
    expect(afterRevoke.activeSpeakerId).toBeNull();
    expect(afterRevoke.unmutedParticipantIds).toEqual([]);
    expect(afterRevoke.error).toBe(MIC_PERMISSION_ENDED_MESSAGE);

    // Stale activeSpeaker event for muted self must NOT revive the green ring
    meeting.participantsEmitter.emit("activeSpeaker", { peerId: meeting.self.id });
    expect(client.getState().activeSpeakerId).toBeNull();

    // 3. Clicking mic again immediately re-triggers mic-permission.html instead of silently failing
    await client.setMuted(false);
    expect(onNeedsMicPermission).toHaveBeenCalledTimes(1);
    expect(client.getState().error).toBe(MIC_PERMISSION_REQUIRED_MESSAGE);

    // 4. User now grants persistent permission ("Allow while visiting"),
    //    and RealtimeKit's enableAudio() hits the dead-track bug (stays audioEnabled=false).
    //    Client probes getUserMedia, stops probe track, and recovers cleanly via setupTracks({ audio: true })!
    permState = "granted";
    const probeStop = vi.fn();
    getUserMediaMock.mockResolvedValueOnce({
      getTracks: () => [{ stop: probeStop }],
    });
    meeting.self.enableAudio.mockImplementationOnce(async () => {
      // Simulate RealtimeKit BaseMediaHandler.unmuteTrack() stalling on dead track
      meeting.self.audioEnabled = false;
    });

    await client.setMuted(false);
    expect(probeStop).toHaveBeenCalledTimes(1);
    expect(meeting.self.setupTracks).toHaveBeenCalledWith({ audio: true });
    expect(client.getState().status).toBe("CONNECTED");
    expect(client.getState().micMuted).toBe(false);
    expect(client.getState().error).toBeNull();
    expect(client.getState().unmutedParticipantIds).toContain("trader-self:1111");

    await client.disconnect();
  });

  it("opens mic permission helper when enableAudio swallows NotAllowedError and permissions.query is stale", async () => {
    const meeting = createMockMeeting();
    const onNeedsMicPermission = vi.fn();
    const client = new RealtimeVoiceClient({
      onStateChange: () => {},
      onNeedsMicPermission,
    });

    await client.connect("token-2", true);

    // Permissions API falsely reports granted, but RealtimeKit enableAudio fails silently
    // and direct getUserMedia probe rejects with NotAllowedError
    permState = "granted";
    meeting.self.enableAudio.mockImplementationOnce(async () => {
      meeting.onError?.({
        code: "1601",
        message: "[ERR1601]: {Media} NotAllowedError: Permission denied",
      });
      meeting.self.audioEnabled = false;
    });
    getUserMediaMock.mockRejectedValueOnce(
      new DOMException("Permission denied", "NotAllowedError"),
    );

    await client.setMuted(false);

    expect(onNeedsMicPermission).toHaveBeenCalledTimes(1);
    expect(client.getState().status).toBe("CONNECTED");
    expect(client.getState().micMuted).toBe(true);
    expect(client.getState().error).toBe(MIC_PERMISSION_REQUIRED_MESSAGE);

    await client.disconnect();
  });

  it("reports missing microphone cleanly without falsely opening mic-permission tab", async () => {
    const meeting = createMockMeeting();
    const onNeedsMicPermission = vi.fn();
    const client = new RealtimeVoiceClient({
      onStateChange: () => {},
      onNeedsMicPermission,
    });

    await client.connect("token-3", true);
    meeting.self.enableAudio.mockImplementationOnce(async () => {
      meeting.self.audioEnabled = false;
    });
    getUserMediaMock.mockRejectedValueOnce(new DOMException("No device", "NotFoundError"));

    await client.setMuted(false);

    expect(onNeedsMicPermission).not.toHaveBeenCalled();
    expect(client.getState().status).toBe("CONNECTED");
    expect(client.getState().micMuted).toBe(true);
    expect(client.getState().error).toBe(MIC_NO_DEVICE_MESSAGE);

    await client.disconnect();
  });

  it("clears self speaking ring on intentional mute/force_mute without triggering revocation error", async () => {
    const meeting = createMockMeeting();
    const client = new RealtimeVoiceClient({
      onStateChange: () => {},
      onNeedsMicPermission: vi.fn(),
    });

    await client.connect("token-4", true);
    await client.setMuted(false);
    meeting.participantsEmitter.emit("activeSpeaker", { peerId: meeting.self.id });
    expect(client.getState().activeSpeakerId).toBe("trader-self:1111");

    await client.setMuted(true);
    expect(client.getState().micMuted).toBe(true);
    expect(client.getState().activeSpeakerId).toBeNull();
    expect(client.getState().error).toBeNull();

    await client.disconnect();
  });

  it("clears sticky activeSpeakerId when a remote participant mutes", async () => {
    const meeting = createMockMeeting();
    const client = new RealtimeVoiceClient({
      onStateChange: () => {},
      onNeedsMicPermission: vi.fn(),
    });

    await client.connect("token-5", true);

    const remotePeer = {
      id: "rtk-remote-1",
      customParticipantId: "alice:9999",
      audioEnabled: true,
      audioTrack: null,
    };
    meeting.joinedPeers.set(remotePeer.id, remotePeer);
    meeting.joinedEmitter.emit("participantJoined", remotePeer);
    meeting.participantsEmitter.emit("activeSpeaker", { peerId: remotePeer.id });
    expect(client.getState().activeSpeakerId).toBe("alice:9999");

    // Remote teammate mutes — sticky activeSpeakerId must clear
    remotePeer.audioEnabled = false;
    meeting.joinedEmitter.emit("audioUpdate", remotePeer);
    expect(client.getState().activeSpeakerId).toBeNull();
    expect(client.getState().unmutedParticipantIds).toEqual([]);

    await client.disconnect();
  });
});
