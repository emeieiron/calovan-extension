import { describe, expect, it } from "vitest";
import {
  computePipWindowBounds,
  isCalovanSignerUrl,
  isInjectableWebUrl,
  isInternalExtensionUrl,
  isPhoenixTradeUrl,
  PIP_FULL_HEIGHT,
  PIP_FULL_WIDTH,
  shouldAutoInjectFloatingOverlay,
  shouldAutoSnapOnPhoenixClose,
  shouldAutoSnapOnTabSwitch,
} from "../src/background/autoPipPolicy";

describe("autoPipPolicy (Live Room gated)", () => {
  it("snaps into Mini-Strip PiP on closing the last phoenix.trade tab ONLY while in a Live Room", () => {
    expect(
      shouldAutoSnapOnPhoenixClose({
        autoPipOnClose: true,
        inRoom: true,
        isWindowClosing: false,
        remainingPhoenixTabs: 0,
        standalonePipOpen: false,
      }),
    ).toBe(true);

    // Never triggers during solo browsing when not in a Live Room
    expect(
      shouldAutoSnapOnPhoenixClose({
        autoPipOnClose: true,
        inRoom: false,
        isWindowClosing: false,
        remainingPhoenixTabs: 0,
        standalonePipOpen: false,
      }),
    ).toBe(false);

    // Do not spawn if browser window itself is closing
    expect(
      shouldAutoSnapOnPhoenixClose({
        autoPipOnClose: true,
        inRoom: true,
        isWindowClosing: true,
        remainingPhoenixTabs: 0,
        standalonePipOpen: false,
      }),
    ).toBe(false);

    // Do not spawn if another phoenix.trade tab is still open
    expect(
      shouldAutoSnapOnPhoenixClose({
        autoPipOnClose: true,
        inRoom: true,
        isWindowClosing: false,
        remainingPhoenixTabs: 1,
        standalonePipOpen: false,
      }),
    ).toBe(false);

    // Do not spawn if standalone PiP is already open or user disabled setting
    expect(
      shouldAutoSnapOnPhoenixClose({
        autoPipOnClose: true,
        inRoom: true,
        isWindowClosing: false,
        remainingPhoenixTabs: 0,
        standalonePipOpen: true,
      }),
    ).toBe(false);

    expect(
      shouldAutoSnapOnPhoenixClose({
        autoPipOnClose: false,
        inRoom: true,
        isWindowClosing: false,
        remainingPhoenixTabs: 0,
        standalonePipOpen: false,
      }),
    ).toBe(false);

    // Do not duplicate when manual OS-level Document PiP is already open
    expect(
      shouldAutoSnapOnPhoenixClose({
        autoPipOnClose: true,
        inRoom: true,
        isWindowClosing: false,
        remainingPhoenixTabs: 0,
        standalonePipOpen: false,
        documentPipOpen: true,
      }),
    ).toBe(false);
  });

  it("auto-follows on tab switch away from Phoenix ONLY while in a Live Room and respects dismissal, internal extension pages & Document PiP", () => {
    expect(
      shouldAutoSnapOnTabSwitch({
        autoPipOnTabSwitch: true,
        inRoom: true,
        leftPhoenixTab: true,
        enteredPhoenixTab: false,
        enteredExtensionPage: false,
        documentPipOpen: false,
        standalonePipOpen: false,
        dismissedForCurrentVisit: false,
      }),
    ).toBe(true);

    // Never pops up when NOT in a Live Room
    expect(
      shouldAutoSnapOnTabSwitch({
        autoPipOnTabSwitch: true,
        inRoom: false,
        leftPhoenixTab: true,
        enteredPhoenixTab: false,
        enteredExtensionPage: false,
        documentPipOpen: false,
        standalonePipOpen: false,
        dismissedForCurrentVisit: false,
      }),
    ).toBe(false);

    // Never pops up over internal Calovan extension pages (mic-permission, passkey-auth, pip, etc.)
    expect(
      shouldAutoSnapOnTabSwitch({
        autoPipOnTabSwitch: true,
        inRoom: true,
        leftPhoenixTab: true,
        enteredPhoenixTab: false,
        enteredExtensionPage: true,
        documentPipOpen: false,
        standalonePipOpen: false,
        dismissedForCurrentVisit: false,
      }),
    ).toBe(false);

    // Respects manual dismissal during current visit
    expect(
      shouldAutoSnapOnTabSwitch({
        autoPipOnTabSwitch: true,
        inRoom: true,
        leftPhoenixTab: true,
        enteredPhoenixTab: false,
        enteredExtensionPage: false,
        documentPipOpen: false,
        standalonePipOpen: false,
        dismissedForCurrentVisit: true,
      }),
    ).toBe(false);

    // Never duplicates when Document PiP is already open
    expect(
      shouldAutoSnapOnTabSwitch({
        autoPipOnTabSwitch: true,
        inRoom: true,
        leftPhoenixTab: true,
        enteredPhoenixTab: false,
        enteredExtensionPage: false,
        documentPipOpen: true,
        standalonePipOpen: false,
        dismissedForCurrentVisit: false,
      }),
    ).toBe(false);

    // Does not trigger when switching between two non-Phoenix tabs
    expect(
      shouldAutoSnapOnTabSwitch({
        autoPipOnTabSwitch: true,
        inRoom: true,
        leftPhoenixTab: false,
        enteredPhoenixTab: false,
        enteredExtensionPage: false,
        documentPipOpen: false,
        standalonePipOpen: false,
        dismissedForCurrentVisit: false,
      }),
    ).toBe(false);
  });

  it("identifies all internal Calovan extension pages strictly by extension origin", () => {
    const extOrigin = "chrome-extension://amiplbnichijkfnfkgaanaligkmbhebo/";
    expect(isInternalExtensionUrl(`${extOrigin}mic-permission.html`, extOrigin)).toBe(true);
    expect(isInternalExtensionUrl(`${extOrigin}passkey-auth.html?req=abc`, extOrigin)).toBe(true);
    expect(isInternalExtensionUrl(`${extOrigin}pip.html?mode=mini`, extOrigin)).toBe(true);
    expect(isInternalExtensionUrl(`${extOrigin}sidepanel.html`, extOrigin)).toBe(true);

    // External URLs and other extensions are never treated as internal Calovan pages
    expect(
      isInternalExtensionUrl("chrome-extension://otherextensionid/popup.html", extOrigin),
    ).toBe(false);
    expect(isInternalExtensionUrl("https://phoenix.trade/market/SOL-PERP", extOrigin)).toBe(false);
    expect(isInternalExtensionUrl("https://youtube.com", extOrigin)).toBe(false);
    expect(isInternalExtensionUrl("", extOrigin)).toBe(false);
    expect(isInternalExtensionUrl(undefined, extOrigin)).toBe(false);
  });

  it("gates intelligent auto-inject strictly to live rooms without manual OS PiP or mic permission", () => {
    const base = {
      autoPipOnTabSwitch: true,
      inRoom: true,
      isInjectableTab: true,
      enteredPhoenixTab: false,
      enteredExtensionPage: false,
      micPermissionActive: false,
      documentPipOpen: false,
      standalonePipOpen: false,
      dismissedForCurrentVisit: false,
    };

    expect(shouldAutoInjectFloatingOverlay(base)).toBe(true);
    expect(shouldAutoInjectFloatingOverlay({ ...base, inRoom: false })).toBe(false);
    expect(shouldAutoInjectFloatingOverlay({ ...base, autoPipOnTabSwitch: false })).toBe(false);
    expect(shouldAutoInjectFloatingOverlay({ ...base, isInjectableTab: false })).toBe(false);
    expect(shouldAutoInjectFloatingOverlay({ ...base, enteredPhoenixTab: true })).toBe(false);
    expect(shouldAutoInjectFloatingOverlay({ ...base, enteredExtensionPage: true })).toBe(false);
    // Never auto-inject during microphone permission requests
    expect(shouldAutoInjectFloatingOverlay({ ...base, micPermissionActive: true })).toBe(false);
    // Strict mutual exclusion with manual OS-level Document PiP & standalone PiP
    expect(shouldAutoInjectFloatingOverlay({ ...base, documentPipOpen: true })).toBe(false);
    expect(shouldAutoInjectFloatingOverlay({ ...base, standalonePipOpen: true })).toBe(false);
    // Respect user dismissal until returning to Phoenix
    expect(shouldAutoInjectFloatingOverlay({ ...base, dismissedForCurrentVisit: true })).toBe(false);
  });

  it("identifies injectable web tabs while excluding Phoenix, mic-permission, signer, and restricted browser pages", () => {
    const extOrigin = "chrome-extension://amiplbnichijkfnfkgaanaligkmbhebo/";

    expect(isInjectableWebUrl("https://x.com/home", extOrigin)).toBe(true);
    expect(isInjectableWebUrl("https://twitter.com/calovan", extOrigin)).toBe(true);
    expect(isInjectableWebUrl("https://discord.com/channels/@me", extOrigin)).toBe(true);
    expect(isInjectableWebUrl("http://localhost:3000/dashboard", extOrigin)).toBe(true);

    // Excluded destinations
    expect(isPhoenixTradeUrl("https://www.phoenix.trade/SOL")).toBe(true);
    expect(isCalovanSignerUrl("https://live.calovan.xyz/sign?req=123")).toBe(true);
    expect(isInjectableWebUrl("https://www.phoenix.trade/SOL", extOrigin)).toBe(false);
    expect(isInjectableWebUrl("https://phoenix.trade/BTC", extOrigin)).toBe(false);
    expect(isInjectableWebUrl(`${extOrigin}mic-permission.html`, extOrigin)).toBe(false);
    expect(isInjectableWebUrl(`${extOrigin}passkey-auth.html?req=abc`, extOrigin)).toBe(false);
    expect(isInjectableWebUrl(`${extOrigin}pip.html?embedded=1`, extOrigin)).toBe(false);
    expect(isInjectableWebUrl("https://live.calovan.xyz/sign?req=abc", extOrigin)).toBe(false);
    expect(isInjectableWebUrl("chrome://extensions", extOrigin)).toBe(false);
    expect(isInjectableWebUrl("chrome://newtab/", extOrigin)).toBe(false);
    expect(isInjectableWebUrl("https://chromewebstore.google.com/detail/xyz", extOrigin)).toBe(false);
    expect(isInjectableWebUrl("https://chrome.google.com/webstore/detail/xyz", extOrigin)).toBe(false);
    expect(isInjectableWebUrl("about:blank", extOrigin)).toBe(false);
    expect(isInjectableWebUrl("", extOrigin)).toBe(false);
  });

  it("docks the unified PiP window cleanly at top-right of the anchor Chrome window", () => {
    expect(
      computePipWindowBounds(
        { left: 100, top: 40, width: 1440, height: 900 },
        PIP_FULL_WIDTH,
        PIP_FULL_HEIGHT,
      ),
    ).toEqual({
      left: 1112,
      top: 112,
      width: PIP_FULL_WIDTH,
      height: PIP_FULL_HEIGHT,
    });

    expect(computePipWindowBounds(null, PIP_FULL_WIDTH, PIP_FULL_HEIGHT)).toEqual({
      left: 852,
      top: 72,
      width: PIP_FULL_WIDTH,
      height: PIP_FULL_HEIGHT,
    });
  });
});
