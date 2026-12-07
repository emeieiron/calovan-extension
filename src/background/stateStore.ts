import type { UiToBackgroundMessage } from "../shared/extensionMessages";
import type { ExtensionStateSnapshot } from "../shared/roomTypes";

export interface StorageBackend<T> {
  load(): Promise<T>;
  save(next: T): Promise<void>;
}

/**
 * FIFO-serialized async state store preventing read-modify-write races across
 * concurrent MV3 service worker handlers (WebSocket ticks, voice callbacks, UI actions).
 */
export class SerializedStateStore<T> {
  private chain: Promise<void> = Promise.resolve();

  constructor(private readonly backend: StorageBackend<T>) {}

  read(): Promise<T> {
    return this.runExclusive(() => this.backend.load());
  }

  update(updater: (prev: T) => T): Promise<T> {
    return this.runExclusive(async () => {
      const prev = await this.backend.load();
      const next = updater(prev);
      if (next !== prev) {
        await this.backend.save(next);
      }
      return next;
    });
  }

  private runExclusive<R>(task: () => Promise<R>): Promise<R> {
    const run = this.chain.then(task, task);
    this.chain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }
}

export function isMatchingGeneration(incomingGen: number, activeGen: number): boolean {
  return Number.isFinite(incomingGen) && incomingGen === activeGen;
}

/**
 * Guards UI surfaces against applying an older out-of-order snapshot over a newer one.
 */
export function shouldApplySnapshot(
  current: ExtensionStateSnapshot | null,
  incoming: ExtensionStateSnapshot,
): boolean {
  if (!current) return true;
  if (incoming.sessionGeneration > current.sessionGeneration) return true;
  if (incoming.sessionGeneration < current.sessionGeneration) return false;
  return incoming.stateVersion >= current.stateVersion;
}

const ROOM_SESSION_ERROR_MESSAGE_TYPES = new Set<UiToBackgroundMessage["type"]>([
  "START_ROOM",
  "JOIN_ROOM",
  "LEAVE_ROOM",
  "END_ROOM",
  "SWITCH_MARKET_FROM_HOST",
  "FOLLOW_HOST_MARKET",
]);

/**
 * Only room-lifecycle errors belong in the global `session.error` banner rendered in the Room tab.
 * Trade execution, quoting, collateral checks, and wallet actions return errors strictly to their caller
 * so issues like "Insufficient funds" never leak onto the Room lobby.
 */
export function shouldPersistErrorToRoomSession(
  msgType: UiToBackgroundMessage["type"],
): boolean {
  return ROOM_SESSION_ERROR_MESSAGE_TYPES.has(msgType);
}
