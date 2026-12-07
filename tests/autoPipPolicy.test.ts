import { describe, expect, it } from "vitest";
import {
  computePipWindowBounds,
  shouldAutoSnapOnPhoenixClose,
  shouldAutoSnapOnTabSwitch,
} from "../src/background/autoPipPolicy";

describe("autoPipPolicy", () => {
  it("snaps into PiP when closing the last phoenix.trade tab, but never on window quit or duplicate", () => {
    expect(
      shouldAutoSnapOnPhoenixClose({
        autoPipOnClose: true,
        isWindowClosing: false,
        remainingPhoenixTabs: 0,
        standalonePipOpen: false,
      }),
    ).toBe(true);

    // Do not spawn if browser window itself is closing
    expect(
      shouldAutoSnapOnPhoenixClose({
        autoPipOnClose: true,
        isWindowClosing: true,
        remainingPhoenixTabs: 0,
        standalonePipOpen: false,
      }),
    ).toBe(false);

    // Do not spawn if another phoenix.trade tab is still open
    expect(
      shouldAutoSnapOnPhoenixClose({
        autoPipOnClose: true,
        isWindowClosing: false,
        remainingPhoenixTabs: 1,
        standalonePipOpen: false,
      }),
    ).toBe(false);

    // Do not spawn if standalone PiP is already open or user disabled setting
    expect(
      shouldAutoSnapOnPhoenixClose({
        autoPipOnClose: true,
        isWindowClosing: false,
        remainingPhoenixTabs: 0,
        standalonePipOpen: true,
      }),
    ).toBe(false);

    expect(
      shouldAutoSnapOnPhoenixClose({
        autoPipOnClose: false,
        isWindowClosing: false,
        remainingPhoenixTabs: 0,
        standalonePipOpen: false,
      }),
    ).toBe(false);
  });

  it("snaps into PiP on tab switch away from Phoenix and respects dismissal & active PiP", () => {
    expect(
      shouldAutoSnapOnTabSwitch({
        autoPipOnTabSwitch: true,
        leftPhoenixTab: true,
        enteredPhoenixTab: false,
        enteredExtensionPip: false,
        documentPipOpen: false,
        standalonePipOpen: false,
        dismissedForCurrentVisit: false,
      }),
    ).toBe(true);

    // Respects manual dismissal during current visit
    expect(
      shouldAutoSnapOnTabSwitch({
        autoPipOnTabSwitch: true,
        leftPhoenixTab: true,
        enteredPhoenixTab: false,
        enteredExtensionPip: false,
        documentPipOpen: false,
        standalonePipOpen: false,
        dismissedForCurrentVisit: true,
      }),
    ).toBe(false);

    // Never duplicates when Document PiP is already open
    expect(
      shouldAutoSnapOnTabSwitch({
        autoPipOnTabSwitch: true,
        leftPhoenixTab: true,
        enteredPhoenixTab: false,
        enteredExtensionPip: false,
        documentPipOpen: true,
        standalonePipOpen: false,
        dismissedForCurrentVisit: false,
      }),
    ).toBe(false);

    // Does not trigger when switching between two non-Phoenix tabs or into PiP itself
    expect(
      shouldAutoSnapOnTabSwitch({
        autoPipOnTabSwitch: true,
        leftPhoenixTab: false,
        enteredPhoenixTab: false,
        enteredExtensionPip: false,
        documentPipOpen: false,
        standalonePipOpen: false,
        dismissedForCurrentVisit: false,
      }),
    ).toBe(false);
  });

  it("docks the standalone PiP popup cleanly at top-right of the anchor Chrome window", () => {
    expect(
      computePipWindowBounds({ left: 100, top: 40, width: 1440, height: 900 }, 400, 626),
    ).toEqual({
      left: 1124,
      top: 112,
      width: 400,
      height: 626,
    });

    // Clamps safely for narrow/missing coordinates
    expect(computePipWindowBounds(null, 400, 626)).toEqual({
      left: 864,
      top: 72,
      width: 400,
      height: 626,
    });
  });
});
