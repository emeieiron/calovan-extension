import { describe, expect, it } from "vitest";
import {
  isExtensionPageSender,
  isHostedSignerSender,
  isOffscreenSender,
  isPasskeyAuthSender,
  isTrackedFloatingOverlaySender,
  isTrustedCalovanUiSender,
  sanitizePreferencePatch,
} from "../src/background/senderSecurity";
import { base64ToBytes, bytesToBase58, bytesToBase64, toArrayBuffer } from "../src/shared/encoding";

describe("senderSecurity (MV3 message sender guards & preference allowlist)", () => {
  const EXT_ID = "abcdefghijklmnopabcdefghijklmnop";

  it("restricts offscreen, passkey-auth, extension-page, and hosted signer senders strictly", () => {
    const offscreen = { id: EXT_ID, url: `chrome-extension://${EXT_ID}/offscreen.html` };
    const passkey = { id: EXT_ID, url: `chrome-extension://${EXT_ID}/passkey-auth.html?req=pk_123` };
    const sidepanel = { id: EXT_ID, url: `chrome-extension://${EXT_ID}/sidepanel.html` };
    const phoenixTab = {
      id: EXT_ID,
      url: "https://www.phoenix.trade/SOL",
      tab: { id: 42, url: "https://www.phoenix.trade/SOL" },
    };
    const signerTab = {
      id: EXT_ID,
      url: "https://live.calovan.xyz/sign?req=sign_abc",
      tab: { id: 99, url: "https://live.calovan.xyz/sign?req=sign_abc" },
    };
    const foreignExt = { id: "other-ext", url: "chrome-extension://other-ext/popup.html" };
    const untrustedSite = {
      id: EXT_ID,
      url: "https://evil.example/sign?req=123",
      tab: { id: 77, url: "https://evil.example/sign?req=123" },
    };

    expect(isOffscreenSender(offscreen, EXT_ID)).toBe(true);
    expect(isOffscreenSender(sidepanel, EXT_ID)).toBe(false);
    expect(isOffscreenSender(phoenixTab, EXT_ID)).toBe(false);

    expect(isPasskeyAuthSender(passkey, EXT_ID)).toBe(true);
    expect(isPasskeyAuthSender(sidepanel, EXT_ID)).toBe(false);
    expect(isPasskeyAuthSender(phoenixTab, EXT_ID)).toBe(false);

    expect(isExtensionPageSender(sidepanel, EXT_ID)).toBe(true);
    expect(isExtensionPageSender(passkey, EXT_ID)).toBe(true);
    expect(isExtensionPageSender(phoenixTab, EXT_ID)).toBe(false);
    expect(isExtensionPageSender(signerTab, EXT_ID)).toBe(false);
    expect(isExtensionPageSender(foreignExt, EXT_ID)).toBe(false);

    expect(isHostedSignerSender(signerTab, EXT_ID, "https://live.calovan.xyz")).toBe(true);
    expect(isHostedSignerSender(phoenixTab, EXT_ID, "https://live.calovan.xyz")).toBe(false);
    expect(isHostedSignerSender(untrustedSite, EXT_ID, "https://live.calovan.xyz")).toBe(false);

    expect(isTrustedCalovanUiSender(sidepanel, EXT_ID)).toBe(true);
    expect(isTrustedCalovanUiSender(phoenixTab, EXT_ID)).toBe(true);
    expect(isTrustedCalovanUiSender(signerTab, EXT_ID)).toBe(false);
    expect(isTrustedCalovanUiSender(untrustedSite, EXT_ID)).toBe(false);

    const allowedOverlayTabs = new Set<number>([101]);
    expect(
      isTrackedFloatingOverlaySender(
        { id: EXT_ID, frameId: 0, url: "https://x.com/home", tab: { id: 101 } },
        EXT_ID,
        allowedOverlayTabs,
      ),
    ).toBe(true);
    expect(
      isTrackedFloatingOverlaySender(
        { id: EXT_ID, frameId: 2, url: "https://x.com/home", tab: { id: 101 } },
        EXT_ID,
        allowedOverlayTabs,
      ),
    ).toBe(false);
    expect(
      isTrackedFloatingOverlaySender(
        { id: EXT_ID, frameId: 0, url: "https://x.com/home", tab: { id: 999 } },
        EXT_ID,
        allowedOverlayTabs,
      ),
    ).toBe(false);
    expect(
      isTrackedFloatingOverlaySender(
        { id: "other-ext", frameId: 0, url: "https://x.com/home", tab: { id: 101 } },
        EXT_ID,
        allowedOverlayTabs,
      ),
    ).toBe(false);
  });

  it("allowlists only user-editable preferences and drops injected backend endpoints", () => {
    const patch = sanitizePreferencePatch({
      displayName: "Trader",
      walletAddress: " 9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM ",
      sharePosition: false,
      autoFollowMarket: true,
      roomBaseUrl: "https://evil.example",
      solanaRpcUrl: "https://evil.example/rpc",
      jupiterApiKey: "injected",
    } as Record<string, unknown>);

    expect(patch).toEqual({
      displayName: "Trader",
      walletAddress: "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM",
      sharePosition: false,
      autoFollowMarket: true,
    });
    expect("roomBaseUrl" in patch).toBe(false);
    expect("solanaRpcUrl" in patch).toBe(false);
    expect("jupiterApiKey" in patch).toBe(false);
  });
});

describe("encoding (shared base64, ArrayBuffer & base58 helpers)", () => {
  it("round-trips bytes cleanly across base64 and encodes leading-zero base58 bytes", () => {
    const sample = crypto.getRandomValues(new Uint8Array(64));
    const b64 = bytesToBase64(sample);
    expect(Array.from(base64ToBytes(b64))).toEqual(Array.from(sample));

    const ab = toArrayBuffer(sample.subarray(4, 20));
    expect(ab.byteLength).toBe(16);
    expect(Array.from(new Uint8Array(ab))).toEqual(Array.from(sample.subarray(4, 20)));

    expect(bytesToBase58(new Uint8Array([0, 0, 1]))).toBe("112");
    expect(bytesToBase58(new Uint8Array([]))).toBe("");
  });
});
