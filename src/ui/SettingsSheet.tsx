import React, { useEffect, useRef, useState } from "react";
import {
  ArrowDownToLine,
  ArrowLeft,
  ArrowUpFromLine,
  Check,
  Copy,
  Fingerprint,
  KeyRound,
  Lock,
  Sparkles,
  Trash2,
  Unlock,
  Wallet,
} from "lucide-react";
import {
  checkJupiterTopUpReadiness,
  checkJupiterWithdrawReadiness,
  checkPhoenixAuthorizationReadiness,
  DEFAULT_SESSION_TOPUP_SOL_GAS,
  LOW_SESSION_SOL_THRESHOLD,
  MIN_DELEGATE_TX_SOL_GAS,
  MIN_OPTION2_SOL_GAS,
  resolveJupiterAccountStatus,
  resolvePhoenixAccountStatus,
} from "../background/hybridExecutionPolicy";
import type { BackgroundResponse, UiToBackgroundMessage } from "../shared/extensionMessages";
import { createVaultPasskey, verifyVaultPasskey } from "../shared/passkeyClient";
import type { ExtensionStateSnapshot } from "../shared/roomTypes";
import { isValidSolanaAddress } from "../venues/phoenix/phoenixApi";
import { PerpVenueIcon } from "./PerpVenueIcon";
import { GlassSwitch } from "./liquidGlass/components";
import {
  animated,
  SpringCollapse,
  SPRING_SNAPPY,
  useMotionImmediate,
  useTransition,
} from "./motion";

interface SettingsSheetProps {
  snapshot: ExtensionStateSnapshot;
  surface?: "popup" | "sidepanel" | "pip" | "overlay";
  onSendMessage: (
    msg: UiToBackgroundMessage,
  ) => Promise<BackgroundResponse | undefined> | Promise<unknown> | void;
  onClose: () => void;
}

function shortAddr(addr: string | null | undefined): string {
  if (!addr) return "Not connected";
  if (addr.length <= 12) return addr;
  return `${addr.slice(0, 4)}…${addr.slice(-4)}`;
}

/**
 * Unified Settings sheet (Signer-First hierarchy):
 * 1. Wallet (Main Wallet + shared 1-Click Passkey custody, plus pre-wallet Import Key)
 * 2. Venues (Contextual — hidden when disconnected; shows Phoenix & Jupiter as separate peer cards)
 * 3. Room & Preferences (Display name, Privacy, Auto-PiP)
 */
export const SettingsSheet: React.FC<SettingsSheetProps> = ({
  snapshot,
  surface = "popup",
  onSendMessage,
  onClose,
}) => {
  const { preferences, pipWallet } = snapshot;

  // Popup closes on OS Touch ID focus shift & overlay runs on phoenix.trade origin -> delegate to dedicated extension Passkey window.
  // Side Panel & Standalone PiP stay open on chrome-extension:// -> run WebAuthn inline in 1 tap!
  const canRunPasskeyInline =
    (surface === "sidepanel" || surface === "pip") &&
    typeof window !== "undefined" &&
    window.location.protocol === "chrome-extension:";
  const isLegacyPassphraseVault = pipWallet.configured && pipWallet.unlockMethod === "passphrase";

  const hasMainWallet = Boolean(preferences.walletAddress.trim());
  const hasAnySigner = hasMainWallet || pipWallet.configured;

  const [createMode, setCreateMode] = useState<"generate" | "import">("generate");
  const [preWalletImportOpen, setPreWalletImportOpen] = useState(false);
  const [legacyPassphrase, setLegacyPassphrase] = useState("");
  const [importSecret, setImportSecret] = useState("");
  const [legacyExportPassphrase, setLegacyExportPassphrase] = useState("");
  const [showExportBox, setShowExportBox] = useState(false);
  const [exportedSecret, setExportedSecret] = useState<string | null>(null);
  const [confirmWipe, setConfirmWipe] = useState(false);
  const [copiedKey, setCopiedKey] = useState<"pub" | "sec" | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [aliasDraft, setAliasDraft] = useState(preferences.displayName);
  const [walletDraft, setWalletDraft] = useState(preferences.walletAddress);
  const [manualWalletOpen, setManualWalletOpen] = useState(false);

  const [jupiterDrawer, setJupiterDrawer] = useState<"none" | "topup" | "withdraw">("none");
  const [topUpUsdcText, setTopUpUsdcText] = useState("25");
  const [topUpIncludeSol, setTopUpIncludeSol] = useState<boolean>(
    () => (pipWallet.solBalance ?? 0) < LOW_SESSION_SOL_THRESHOLD,
  );
  const [withdrawUsdcText, setWithdrawUsdcText] = useState("");
  const [withdrawSweepSol, setWithdrawSweepSol] = useState(false);

  const aliasFocusedRef = useRef(false);
  const walletFocusedRef = useRef(false);
  const lastAutoRefreshAtRef = useRef(0);

  // Auto-refresh balances, delegation & page wallet detection on open and when returning focus
  useEffect(() => {
    const triggerSilentRefresh = () => {
      const now = Date.now();
      if (now - lastAutoRefreshAtRef.current < 5_000) return;
      lastAutoRefreshAtRef.current = now;
      void Promise.resolve(onSendMessage({ type: "PIP_WALLET_REFRESH_STATUS" })).catch(() => {});
    };

    triggerSilentRefresh();
    const onFocus = () => triggerSilentRefresh();
    const onVis = () => {
      if (document.visibilityState === "visible") triggerSilentRefresh();
    };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVis);
    return () => {
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [onSendMessage]);

  useEffect(() => {
    if (pipWallet.solBalance !== null) {
      setTopUpIncludeSol(pipWallet.solBalance < LOW_SESSION_SOL_THRESHOLD);
    }
  }, [pipWallet.solBalance]);

  useEffect(() => {
    if (!notice) return;
    const t = window.setTimeout(() => setNotice(null), 3_500);
    return () => window.clearTimeout(t);
  }, [notice]);

  useEffect(() => {
    if (pipWallet.configured || hasMainWallet) {
      setPreWalletImportOpen(false);
    }
  }, [pipWallet.configured, hasMainWallet]);

  useEffect(() => {
    if (!aliasFocusedRef.current) setAliasDraft(preferences.displayName);
  }, [preferences.displayName]);

  useEffect(() => {
    if (!walletFocusedRef.current) setWalletDraft(preferences.walletAddress);
  }, [preferences.walletAddress]);

  const runAction = async (
    actionName: string,
    msg: UiToBackgroundMessage,
    onSuccess?: (res: Extract<BackgroundResponse, { ok: true }>) => void,
  ) => {
    setBusyAction(actionName);
    setError(null);
    setNotice(null);
    try {
      const res = (await onSendMessage(msg)) as BackgroundResponse | undefined;
      if (!res) {
        setError("Extension background did not respond.");
        return;
      }
      if (!res.ok) {
        setError(res.error);
        return;
      }
      onSuccess?.(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Action failed.");
    } finally {
      setBusyAction(null);
    }
  };

  const copyValue = async (val: string, kind: "pub" | "sec") => {
    try {
      await navigator.clipboard.writeText(val);
      setCopiedKey(kind);
      setTimeout(() => setCopiedKey(null), 1_600);
    } catch {}
  };

  const handlePasskeyCreateOrImport = async (mode: "generate" | "import") => {
    if (busyAction !== null) return;
    if (mode === "import" && !importSecret.trim()) {
      setError("Paste a Solana private key to import.");
      return;
    }

    const walletLabel = preferences.walletAddress.trim()
      ? shortAddr(preferences.walletAddress.trim())
      : undefined;

    if (!canRunPasskeyInline) {
      await runAction(
        "create",
        {
          type: "OPEN_PASSKEY_AUTH",
          action: mode === "import" ? "import" : "create",
          ...(mode === "import" ? { secretKeyRaw: importSecret.trim() } : {}),
          ...(walletLabel ? { walletLabel } : {}),
        },
        () => {
          setImportSecret("");
          setPreWalletImportOpen(false);
          setNotice("Complete the Passkey prompt in the Calovan verification window.");
        },
      );
      return;
    }

    setBusyAction("create");
    setError(null);
    setNotice(null);
    try {
      const passkey = await createVaultPasskey({ walletLabel });
      const res = (await onSendMessage({
        type: "PIP_WALLET_CREATE_OR_IMPORT_PASSKEY",
        passkey,
        ...(mode === "import" ? { secretKeyRaw: importSecret.trim() } : {}),
      })) as BackgroundResponse | undefined;
      if (!res || !res.ok) {
        setError(!res ? "Extension background did not respond." : res.error);
        return;
      }
      setImportSecret("");
      setPreWalletImportOpen(false);
      setNotice(`1-Click key ready with Passkey: ${shortAddr(res.pipWallet?.publicKey)}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Passkey setup failed.");
    } finally {
      setBusyAction(null);
    }
  };

  const handlePasskeyUnlock = async () => {
    if (busyAction !== null) return;
    if (!canRunPasskeyInline) {
      await runAction("unlock", { type: "OPEN_PASSKEY_AUTH", action: "unlock" }, () => {
        setNotice("Complete the Passkey prompt to unlock 1-Click trading.");
      });
      return;
    }

    setBusyAction("unlock");
    setError(null);
    setNotice(null);
    try {
      const prep = (await onSendMessage({
        type: "PIP_WALLET_PASSKEY_PREPARE",
      })) as BackgroundResponse | undefined;
      if (!prep || !prep.ok || !prep.passkeyChallenge) {
        setError(
          !prep
            ? "Extension background did not respond."
            : !prep.ok
              ? prep.error
              : "Could not start Passkey unlock.",
        );
        return;
      }
      const proof = await verifyVaultPasskey(prep.passkeyChallenge);
      const res = (await onSendMessage({
        type: "PIP_WALLET_UNLOCK_PASSKEY",
        proof,
      })) as BackgroundResponse | undefined;
      if (!res || !res.ok) {
        setError(!res ? "Extension background did not respond." : res.error);
        return;
      }
      setNotice("1-Click key unlocked with Passkey.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Passkey unlock failed.");
    } finally {
      setBusyAction(null);
    }
  };

  const handlePasskeyExport = async () => {
    if (busyAction !== null) return;
    if (!canRunPasskeyInline) {
      await runAction("export", { type: "OPEN_PASSKEY_AUTH", action: "export" }, () => {
        setShowExportBox(false);
        setNotice("Verify your Passkey in the Calovan window to reveal your key.");
      });
      return;
    }

    setBusyAction("export");
    setError(null);
    setNotice(null);
    try {
      const prep = (await onSendMessage({
        type: "PIP_WALLET_PASSKEY_PREPARE",
      })) as BackgroundResponse | undefined;
      if (!prep || !prep.ok || !prep.passkeyChallenge) {
        setError(
          !prep
            ? "Extension background did not respond."
            : !prep.ok
              ? prep.error
              : "Could not start Passkey verification.",
        );
        return;
      }
      const proof = await verifyVaultPasskey(prep.passkeyChallenge);
      const res = (await onSendMessage({
        type: "PIP_WALLET_EXPORT_PASSKEY",
        proof,
      })) as BackgroundResponse | undefined;
      if (!res || !res.ok || !res.exportedSecret) {
        setError(
          !res
            ? "Extension background did not respond."
            : !res.ok
              ? res.error
              : "Could not reveal secret key.",
        );
        return;
      }
      setExportedSecret(res.exportedSecret.secretKeyBase58);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Passkey verification failed.");
    } finally {
      setBusyAction(null);
    }
  };

  const handleSaveManualWallet = async () => {
    const trimmed = walletDraft.trim();
    if (trimmed && !isValidSolanaAddress(trimmed)) {
      setError("Enter a valid Solana address (32–44 base58 chars).");
      return;
    }
    setError(null);
    await onSendMessage({ type: "LINK_WALLET", walletAddress: trimmed });
    setNotice(trimmed ? `Linked wallet ${shortAddr(trimmed)}.` : "Wallet unlinked.");
    setManualWalletOpen(false);
  };

  const solLow =
    pipWallet.configured &&
    pipWallet.solBalance !== null &&
    pipWallet.solBalance < MIN_OPTION2_SOL_GAS;

  const mainSolLow =
    hasMainWallet &&
    pipWallet.phoenixOwnerWallet === preferences.walletAddress.trim() &&
    pipWallet.mainWalletSolBalance !== null &&
    pipWallet.mainWalletSolBalance < MIN_DELEGATE_TX_SOL_GAS;

  const authReadiness = checkPhoenixAuthorizationReadiness(pipWallet, preferences.walletAddress);
  const revokeReadiness = checkPhoenixAuthorizationReadiness(pipWallet, preferences.walletAddress, {
    revoke: true,
  });

  const phoenixStatus = resolvePhoenixAccountStatus(pipWallet, preferences.walletAddress);
  const jupiterStatus = resolveJupiterAccountStatus(pipWallet, preferences.walletAddress);

  const parsedTopUpUsdc = Number(topUpUsdcText);
  const safeTopUpUsdc =
    Number.isFinite(parsedTopUpUsdc) && parsedTopUpUsdc > 0 ? parsedTopUpUsdc : 0;
  const topUpReadiness = checkJupiterTopUpReadiness(pipWallet, preferences.walletAddress, {
    usdcAmount: safeTopUpUsdc,
    includeSolGas: topUpIncludeSol,
    solGasAmount: DEFAULT_SESSION_TOPUP_SOL_GAS,
  });

  const parsedWithdrawUsdc = Number(withdrawUsdcText);
  const safeWithdrawUsdc =
    Number.isFinite(parsedWithdrawUsdc) && parsedWithdrawUsdc > 0 ? parsedWithdrawUsdc : 0;
  const withdrawReadiness = checkJupiterWithdrawReadiness(pipWallet, preferences.walletAddress, {
    usdcAmount: safeWithdrawUsdc,
    sweepSol: withdrawSweepSol,
  });

  const topUpButtonLabel = (() => {
    if (busyAction === "topup") return "Approve in Wallet…";
    const parts: string[] = [];
    if (safeTopUpUsdc > 0) parts.push(`$${safeTopUpUsdc.toFixed(safeTopUpUsdc % 1 === 0 ? 0 : 2)}`);
    if (topUpIncludeSol) parts.push(`${DEFAULT_SESSION_TOPUP_SOL_GAS} SOL`);
    return parts.length > 0 ? `Send ${parts.join(" + ")}` : "Enter amount";
  })();

  const phoenixActive =
    phoenixStatus.state === "one_click_delegated" || phoenixStatus.state === "one_click_standalone";
  const phoenixBadgeColor = phoenixActive
    ? "#C4F564"
    : phoenixStatus.state === "wallet_confirm" || phoenixStatus.state === "needs_authorization"
      ? "#64D9E7"
      : "#F5B942";

  const jupiterActive = jupiterStatus.state === "one_click_ready";
  const jupiterBadgeColor = jupiterActive
    ? "#C4F564"
    : jupiterStatus.state === "wallet_confirm"
      ? "#64D9E7"
      : "#F5B942";

  const immediateMotion = useMotionImmediate();
  const activeError = error || (!busyAction ? pipWallet.checkError : null);

  const errorBannerTransition = useTransition(activeError, {
    from: { opacity: 0, y: -6 },
    enter: { opacity: 1, y: 0 },
    leave: { opacity: 0, y: -4 },
    config: SPRING_SNAPPY,
    immediate: immediateMotion,
  });

  const noticeBannerTransition = useTransition(notice, {
    from: { opacity: 0, y: -6 },
    enter: { opacity: 1, y: 0 },
    leave: { opacity: 0, y: -4 },
    config: SPRING_SNAPPY,
    immediate: immediateMotion,
  });

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      {/* Header */}
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
        <button
          type="button"
          className="cal-btn-ghost"
          onClick={onClose}
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 6,
            padding: "4px 8px 4px 2px",
            fontSize: 13,
            fontWeight: 600,
            color: "#F5F7FA",
          }}
        >
          <ArrowLeft size={15} />
          <span>Settings</span>
        </button>
      </div>

      {/* Feedback Banner */}
      {errorBannerTransition((anim, errText) =>
        errText ? (
          <animated.div
            style={{
              padding: "8px 10px",
              borderRadius: 12,
              background: "rgba(255, 118, 107, 0.1)",
              border: "1px solid rgba(255, 118, 107, 0.45)",
              color: "#FF766B",
              fontSize: 11,
              opacity: anim.opacity,
              transform: anim.y.to((y) => `translate3d(0, ${y}px, 0)`),
            }}
          >
            {errText}
          </animated.div>
        ) : null,
      )}
      {noticeBannerTransition((anim, noticeText) =>
        noticeText ? (
          <animated.div
            style={{
              padding: "8px 10px",
              borderRadius: 12,
              background: "rgba(196, 245, 100, 0.1)",
              border: "1px solid rgba(196, 245, 100, 0.36)",
              color: "#C4F564",
              fontSize: 11,
              opacity: anim.opacity,
              transform: anim.y.to((y) => `translate3d(0, ${y}px, 0)`),
            }}
          >
            {noticeText}
          </animated.div>
        ) : null,
      )}

      <div className="cal-settings-grid">
        {/* Column 1: Wallet (Signers) + Contextual Venues (Phoenix & Jupiter) */}
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          {/* 1. WALLET CARD */}
          <div
            className="cal-lg-card"
            data-settings-section="wallet"
            style={{ padding: 12, display: "flex", flexDirection: "column", gap: 10 }}
          >
            <div
              style={{
                fontSize: 10,
                fontWeight: 700,
                letterSpacing: "0.07em",
                color: "#8B93A1",
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
              }}
            >
              <span style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
                <Wallet size={11} color="#C4F564" />
                WALLET
              </span>
            </div>

            {/* Main Wallet Row */}
            <div
              style={{
                padding: "9px 10px",
                borderRadius: 12,
                background: "rgba(0, 0, 0, 0.32)",
                border: "1px solid rgba(255, 255, 255, 0.08)",
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
              }}
            >
              <div style={{ minWidth: 0 }}>
                <div style={{ fontSize: 10, color: "#8B93A1" }}>Main Wallet</div>
                <div
                  className="cal-tabular"
                  style={{
                    fontSize: 12,
                    fontWeight: 600,
                    marginTop: 1,
                    display: "flex",
                    alignItems: "center",
                    gap: 6,
                    flexWrap: "wrap",
                  }}
                >
                  <span>
                    {hasMainWallet ? shortAddr(preferences.walletAddress) : "Not connected"}
                  </span>
                  {hasMainWallet &&
                    pipWallet.phoenixOwnerWallet === preferences.walletAddress.trim() && (
                      <>
                        {pipWallet.mainWalletUsdcBalance !== null && (
                          <span style={{ fontSize: 10.5, fontWeight: 600, color: "#D6DCE6" }}>
                            · ${pipWallet.mainWalletUsdcBalance.toFixed(2)}
                          </span>
                        )}
                        {pipWallet.mainWalletSolBalance !== null && (
                          <span
                            style={{
                              fontSize: 10.5,
                              fontWeight: 600,
                              color: mainSolLow ? "#F5B942" : "#8B93A1",
                            }}
                          >
                            · {pipWallet.mainWalletSolBalance.toFixed(4)} SOL
                          </span>
                        )}
                      </>
                    )}
                </div>
              </div>
              <div style={{ display: "flex", gap: 5, flexShrink: 0 }}>
                <button
                  type="button"
                  className={`cal-lg-chip ${!hasMainWallet ? "cal-lg-chip--lime" : ""}`}
                  disabled={busyAction !== null}
                  onClick={() =>
                    void runAction("connect", { type: "CONNECT_WALLET_VIA_SIGNER" }, (res) => {
                      if (res.walletAddress)
                        setNotice(`Connected ${shortAddr(res.walletAddress)}.`);
                    })
                  }
                >
                  {busyAction === "connect" ? "…" : hasMainWallet ? "Reconnect" : "Connect"}
                </button>
              </div>
            </div>

            {/* Quiet contextual links: pre-wallet Import Key + Paste read-only address */}
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: !hasAnySigner ? "space-between" : "flex-end",
                gap: 8,
                marginTop: -4,
              }}
            >
              {!hasAnySigner && (
                <button
                  type="button"
                  className="cal-btn-ghost"
                  style={{
                    fontSize: 10.5,
                    padding: "2px 4px",
                    color: preWalletImportOpen ? "#C4F564" : "#9AA3B2",
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 4,
                  }}
                  onClick={() => {
                    setPreWalletImportOpen((v) => {
                      const next = !v;
                      if (next) setManualWalletOpen(false);
                      return next;
                    });
                    setError(null);
                  }}
                >
                  <KeyRound size={10} />
                  {preWalletImportOpen ? "Hide import key" : "Import key"}
                </button>
              )}

              <button
                type="button"
                className="cal-btn-ghost"
                style={{ fontSize: 10, padding: "2px 4px", color: "#8B93A1" }}
                onClick={() => {
                  setManualWalletOpen((v) => {
                    const next = !v;
                    if (next) setPreWalletImportOpen(false);
                    return next;
                  });
                }}
              >
                {manualWalletOpen ? "Hide manual address" : "Paste read-only address"}
              </button>
            </div>

            <SpringCollapse open={manualWalletOpen}>
              <div style={{ display: "flex", gap: 6 }}>
                <input
                  type="text"
                  className="cal-input"
                  style={{ height: 32, fontSize: 11 }}
                  placeholder="Solana public address"
                  value={walletDraft}
                  onFocus={() => {
                    walletFocusedRef.current = true;
                  }}
                  onBlur={() => {
                    walletFocusedRef.current = false;
                  }}
                  onChange={(e) => setWalletDraft(e.target.value)}
                />
                <button
                  type="button"
                  className="cal-lg-chip cal-lg-chip--lime"
                  style={{ padding: "0 12px" }}
                  onClick={() => void handleSaveManualWallet()}
                >
                  Save
                </button>
              </div>
            </SpringCollapse>

            {/* Pre-wallet Import Key Drawer (e.g. Phoenix trader/delegated key or funded Jupiter key) */}
            <SpringCollapse open={!hasAnySigner && preWalletImportOpen}>
              <div
                style={{
                  padding: "10px",
                  borderRadius: 12,
                  background: "rgba(0, 0, 0, 0.34)",
                  border: "1px solid rgba(255, 255, 255, 0.09)",
                  display: "flex",
                  flexDirection: "column",
                  gap: 8,
                }}
              >
                <div style={{ fontSize: 11, fontWeight: 600, color: "#E5E8EE" }}>
                  Import existing key
                </div>
                <input
                  type="password"
                  className="cal-input"
                  style={{ height: 32, fontSize: 11 }}
                  placeholder="Base58 or JSON byte-array private key"
                  value={importSecret}
                  onChange={(e) => setImportSecret(e.target.value)}
                />
                <div style={{ fontSize: 10, color: "#8B93A1", lineHeight: 1.4 }}>
                  Encrypted with your device Passkey. Supports standalone Phoenix trader keys,
                  Phoenix delegated keys, and funded Jupiter keys.
                </div>
                <button
                  type="button"
                  className="cal-pill-btn cal-btn-primary"
                  style={{ height: 34, fontSize: 12 }}
                  disabled={busyAction !== null || !importSecret.trim()}
                  onClick={() => void handlePasskeyCreateOrImport("import")}
                >
                  <Fingerprint size={14} />
                  {busyAction === "create" ? "Waiting for Passkey…" : "Import with Passkey"}
                </button>
              </div>
            </SpringCollapse>

            {/* Shared 1-Click Key Section (only shown once Main Wallet is connected or a key is imported) */}
            {hasAnySigner && (
              <div
                data-settings-section="session-key"
                style={{
                  borderTop: "1px solid rgba(255, 255, 255, 0.08)",
                  paddingTop: 10,
                  display: "flex",
                  flexDirection: "column",
                  gap: 8,
                }}
              >
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                  }}
                >
                  <span
                    style={{
                      fontSize: 12,
                      fontWeight: 600,
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 5,
                    }}
                  >
                    <KeyRound size={12} color={pipWallet.unlocked ? "#C4F564" : "#8B93A1"} />
                    1-Click Key
                  </span>
                  <span
                    style={{
                      fontSize: 10,
                      fontWeight: 700,
                      color: !pipWallet.configured
                        ? "#8B93A1"
                        : pipWallet.unlocked
                          ? "#C4F564"
                          : "#F5B942",
                    }}
                  >
                    {!pipWallet.configured
                      ? "Off"
                      : isLegacyPassphraseVault
                        ? pipWallet.unlocked
                          ? "Active"
                          : "Locked"
                        : pipWallet.unlocked
                          ? "Passkey · Active"
                          : "Passkey · Locked"}
                  </span>
                </div>

                {!pipWallet.configured ? (
                  <div style={{ display: "flex", flexDirection: "column", gap: 7 }}>
                    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 5 }}>
                      {(["generate", "import"] as const).map((m) => (
                        <button
                          key={m}
                          type="button"
                          className={`cal-lg-chip ${createMode === m ? "cal-lg-chip--lime" : ""}`}
                          style={{ height: 26, borderRadius: 9 }}
                          onClick={() => setCreateMode(m)}
                        >
                          {m === "generate" ? "Create Key" : "Import Key"}
                        </button>
                      ))}
                    </div>

                    {createMode === "import" && (
                      <input
                        type="password"
                        className="cal-input"
                        style={{ height: 32, fontSize: 11 }}
                        placeholder="Base58 or JSON byte-array private key"
                        value={importSecret}
                        onChange={(e) => setImportSecret(e.target.value)}
                      />
                    )}

                    <div style={{ fontSize: 10.5, color: "#8B93A1", lineHeight: 1.4 }}>
                      Protected with your device Passkey (Touch ID, Face ID, or Windows Hello) for
                      zero-popup signing across venues.
                    </div>

                    <button
                      type="button"
                      className="cal-pill-btn cal-btn-primary"
                      style={{ height: 34, fontSize: 12 }}
                      disabled={
                        busyAction !== null || (createMode === "import" && !importSecret.trim())
                      }
                      onClick={() => void handlePasskeyCreateOrImport(createMode)}
                    >
                      <Fingerprint size={14} />
                      {busyAction === "create"
                        ? "Waiting for Passkey…"
                        : createMode === "generate"
                          ? "Create with Passkey"
                          : "Import with Passkey"}
                    </button>
                  </div>
                ) : (
                  <>
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 6,
                        padding: "6px 8px",
                        borderRadius: 9,
                        background: "rgba(255, 255, 255, 0.04)",
                      }}
                    >
                      <div
                        className="cal-tabular"
                        style={{
                          fontSize: 11,
                          color: "#E5E8EE",
                          display: "flex",
                          alignItems: "center",
                          gap: 5,
                          flexWrap: "wrap",
                          minWidth: 0,
                        }}
                      >
                        <span>{shortAddr(pipWallet.publicKey)}</span>
                        {pipWallet.usdcBalance !== null && (
                          <span style={{ fontSize: 10.5, color: "#C8D0DC" }}>
                            · ${pipWallet.usdcBalance.toFixed(2)}
                          </span>
                        )}
                        {pipWallet.solBalance !== null && (
                          <span
                            style={{
                              fontSize: 10.5,
                              color: solLow ? "#F5B942" : "#8B93A1",
                            }}
                          >
                            · {pipWallet.solBalance.toFixed(4)} SOL
                          </span>
                        )}
                      </div>
                      <button
                        type="button"
                        className="cal-btn-ghost"
                        onClick={() =>
                          pipWallet.publicKey && void copyValue(pipWallet.publicKey, "pub")
                        }
                        style={{
                          fontSize: 10,
                          padding: "2px 6px",
                          display: "inline-flex",
                          alignItems: "center",
                          gap: 4,
                          color: copiedKey === "pub" ? "#C4F564" : "#64D9E7",
                          flexShrink: 0,
                        }}
                      >
                        {copiedKey === "pub" ? <Check size={10} /> : <Copy size={10} />}
                        {copiedKey === "pub" ? "Copied" : "Copy"}
                      </button>
                    </div>

                    {pipWallet.unlockMethod === "passkey_assertion" && (
                      <div style={{ fontSize: 10, color: "#7C8594", lineHeight: 1.35 }}>
                        Passkey-gated unlock (authenticator did not expose WebAuthn PRF hardware key
                        derivation).
                      </div>
                    )}

                    {!pipWallet.unlocked &&
                      (isLegacyPassphraseVault ? (
                        <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
                          <div style={{ display: "flex", gap: 6 }}>
                            <input
                              type="password"
                              className="cal-input"
                              style={{ flex: 1, height: 32, fontSize: 11 }}
                              placeholder="Legacy passphrase to unlock"
                              value={legacyPassphrase}
                              disabled={solLow}
                              onChange={(e) => setLegacyPassphrase(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === "Enter" && legacyPassphrase && !solLow) {
                                  void runAction(
                                    "unlock",
                                    { type: "PIP_WALLET_UNLOCK", passphrase: legacyPassphrase },
                                    () => {
                                      setLegacyPassphrase("");
                                      setNotice("1-Click key unlocked.");
                                    },
                                  );
                                }
                              }}
                            />
                            <button
                              type="button"
                              className="cal-pill-btn cal-btn-primary"
                              style={{ height: 32, padding: "0 12px", fontSize: 11 }}
                              disabled={busyAction !== null || !legacyPassphrase || solLow}
                              onClick={() =>
                                void runAction(
                                  "unlock",
                                  { type: "PIP_WALLET_UNLOCK", passphrase: legacyPassphrase },
                                  () => {
                                    setLegacyPassphrase("");
                                    setNotice("1-Click key unlocked.");
                                  },
                                )
                              }
                            >
                              <Unlock size={11} />
                              Unlock
                            </button>
                          </div>
                          <div style={{ fontSize: 10, color: solLow ? "#F5B942" : "#7C8594" }}>
                            {solLow
                              ? `Add ≥ ${MIN_OPTION2_SOL_GAS} SOL gas to unlock 1-Click.`
                              : "Legacy passphrase key. Wipe below to switch to Passkey."}
                          </div>
                        </div>
                      ) : (
                        <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
                          <button
                            type="button"
                            className="cal-pill-btn cal-btn-primary"
                            style={{ width: "100%", height: 34, fontSize: 12 }}
                            disabled={busyAction !== null || solLow}
                            onClick={() => void handlePasskeyUnlock()}
                          >
                            <Fingerprint size={14} />
                            {busyAction === "unlock"
                              ? "Waiting for Passkey…"
                              : "Unlock with Passkey"}
                          </button>
                          {solLow && (
                            <div style={{ fontSize: 10.5, color: "#F5B942", lineHeight: 1.4 }}>
                              Add ≥ {MIN_OPTION2_SOL_GAS} SOL gas to this key to unlock 1-Click.
                            </div>
                          )}
                        </div>
                      ))}

                    <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                      {pipWallet.unlocked && (
                        <button
                          type="button"
                          className="cal-lg-chip"
                          disabled={busyAction !== null}
                          onClick={() =>
                            void runAction("lock", { type: "PIP_WALLET_LOCK" }, () => {
                              setExportedSecret(null);
                              setNotice("1-Click key locked.");
                            })
                          }
                        >
                          <Lock size={10} />
                          Lock
                        </button>
                      )}
                      <button
                        type="button"
                        className="cal-lg-chip"
                        disabled={busyAction !== null}
                        onClick={() => {
                          if (!isLegacyPassphraseVault && !canRunPasskeyInline) {
                            void handlePasskeyExport();
                            return;
                          }
                          setShowExportBox((v) => !v);
                          setExportedSecret(null);
                        }}
                      >
                        Export Key
                      </button>
                      {!confirmWipe ? (
                        <button
                          type="button"
                          className="cal-lg-chip"
                          style={{ color: "#FF766B", borderColor: "rgba(255,118,107,0.32)" }}
                          onClick={() => setConfirmWipe(true)}
                        >
                          <Trash2 size={10} />
                          Wipe
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="cal-pill-btn cal-btn-danger"
                          style={{ height: 25, padding: "0 10px", fontSize: 10 }}
                          disabled={busyAction !== null}
                          onClick={() =>
                            void runAction("wipe", { type: "PIP_WALLET_WIPE" }, () => {
                              setConfirmWipe(false);
                              setExportedSecret(null);
                              setNotice("1-Click key wiped.");
                            })
                          }
                        >
                          Confirm Wipe
                        </button>
                      )}
                    </div>

                    <SpringCollapse open={showExportBox}>
                      <div
                        style={{
                          padding: 8,
                          borderRadius: 10,
                          background: "rgba(0, 0, 0, 0.36)",
                          border: "1px solid rgba(255, 255, 255, 0.1)",
                          display: "flex",
                          flexDirection: "column",
                          gap: 6,
                        }}
                      >
                        {!exportedSecret ? (
                          isLegacyPassphraseVault ? (
                            <div style={{ display: "flex", gap: 6 }}>
                              <input
                                type="password"
                                className="cal-input"
                                style={{ flex: 1, height: 28, fontSize: 11 }}
                                placeholder="Legacy passphrase to reveal"
                                value={legacyExportPassphrase}
                                onChange={(e) => setLegacyExportPassphrase(e.target.value)}
                              />
                              <button
                                type="button"
                                className="cal-lg-chip cal-lg-chip--lime"
                                disabled={busyAction !== null || !legacyExportPassphrase}
                                onClick={() =>
                                  void runAction(
                                    "export",
                                    {
                                      type: "PIP_WALLET_EXPORT",
                                      passphrase: legacyExportPassphrase,
                                    },
                                    (res) => {
                                      setLegacyExportPassphrase("");
                                      if (res.exportedSecret) {
                                        setExportedSecret(res.exportedSecret.secretKeyBase58);
                                      }
                                    },
                                  )
                                }
                              >
                                Reveal
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              className="cal-pill-btn cal-btn-primary"
                              style={{ width: "100%", height: 32, fontSize: 11.5 }}
                              disabled={busyAction !== null}
                              onClick={() => void handlePasskeyExport()}
                            >
                              <Fingerprint size={13} />
                              {busyAction === "export"
                                ? "Waiting for Passkey…"
                                : "Verify Passkey to Reveal"}
                            </button>
                          )
                        ) : (
                          <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
                            <div
                              className="cal-tabular"
                              style={{
                                fontSize: 10,
                                wordBreak: "break-all",
                                background: "rgba(0,0,0,0.5)",
                                padding: 6,
                                borderRadius: 7,
                                color: "#E5E8EE",
                              }}
                            >
                              {exportedSecret}
                            </div>
                            <div style={{ display: "flex", gap: 6 }}>
                              <button
                                type="button"
                                className="cal-lg-chip"
                                onClick={() => void copyValue(exportedSecret, "sec")}
                              >
                                {copiedKey === "sec" ? "Copied" : "Copy Secret"}
                              </button>
                              <button
                                type="button"
                                className="cal-lg-chip"
                                onClick={() => {
                                  setExportedSecret(null);
                                  setShowExportBox(false);
                                }}
                              >
                                Hide
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    </SpringCollapse>
                  </>
                )}
              </div>
            )}
          </div>

          {/* 2. VENUES SECTION (Contextual — only visible once Main Wallet is connected or a key is imported) */}
          {hasAnySigner && (
            <div
              data-settings-section="venues"
              style={{ display: "flex", flexDirection: "column", gap: 8 }}
            >
              <div
                style={{
                  fontSize: 10,
                  fontWeight: 700,
                  letterSpacing: "0.07em",
                  color: "#8B93A1",
                  paddingLeft: 4,
                }}
              >
                VENUES
              </div>

              {/* Venue Card: Phoenix */}
              <div
                className="cal-lg-card"
                data-settings-venue="phoenix"
                style={{
                  padding: 12,
                  borderColor: phoenixActive ? "rgba(196, 245, 100, 0.32)" : undefined,
                  display: "flex",
                  flexDirection: "column",
                  gap: 8,
                }}
              >
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                  }}
                >
                  <span
                    style={{
                      fontSize: 12.5,
                      fontWeight: 650,
                      color: "#F5F7FA",
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 7,
                    }}
                  >
                    <PerpVenueIcon venueId="phoenix" size={13} />
                    Phoenix
                  </span>
                  <span
                    className="cal-tabular"
                    style={{
                      fontSize: 10,
                      fontWeight: 700,
                      color: phoenixBadgeColor,
                    }}
                  >
                    {phoenixStatus.badge}
                  </span>
                </div>

                <div style={{ fontSize: 10.5, color: "#8B93A1", lineHeight: 1.42 }}>
                  {phoenixStatus.description}
                </div>

                {phoenixStatus.canAuthorize && (
                  <>
                    <button
                      type="button"
                      className="cal-pill-btn cal-btn-primary"
                      style={{ height: 32, fontSize: 11.5 }}
                      disabled={busyAction !== null || !authReadiness.ready}
                      onClick={() =>
                        void runAction(
                          "delegate",
                          { type: "PHOENIX_AUTHORIZE_DELEGATE", revoke: false },
                          (res) => {
                            if (res.delegationResult) setNotice(res.delegationResult.message);
                          },
                        )
                      }
                    >
                      {busyAction === "delegate"
                        ? "Approve in Wallet…"
                        : "Authorize Phoenix 1-Click"}
                    </button>
                    {!authReadiness.ready && authReadiness.blocker && (
                      <div style={{ fontSize: 10.5, color: "#F5B942", lineHeight: 1.4 }}>
                        {authReadiness.blocker}
                      </div>
                    )}
                  </>
                )}

                {phoenixStatus.canRevoke && (
                  <>
                    <button
                      type="button"
                      className="cal-lg-chip"
                      style={{
                        height: 28,
                        alignSelf: "flex-start",
                        color: "#FF766B",
                        borderColor: "rgba(255,118,107,0.34)",
                      }}
                      disabled={busyAction !== null || !revokeReadiness.ready}
                      onClick={() =>
                        void runAction(
                          "revoke",
                          { type: "PHOENIX_AUTHORIZE_DELEGATE", revoke: true },
                          (res) => {
                            if (res.delegationResult) setNotice(res.delegationResult.message);
                          },
                        )
                      }
                    >
                      {busyAction === "revoke" ? "Revoking…" : "Revoke Trade Permission"}
                    </button>
                    {!revokeReadiness.ready && revokeReadiness.blocker && (
                      <div style={{ fontSize: 10.5, color: "#F5B942", lineHeight: 1.4 }}>
                        {revokeReadiness.blocker}
                      </div>
                    )}
                  </>
                )}

                {phoenixStatus.needsOwnerAddress && (
                  <button
                    type="button"
                    className="cal-lg-chip"
                    style={{ height: 27, alignSelf: "flex-start", fontSize: 10.5 }}
                    onClick={() => setManualWalletOpen(true)}
                  >
                    Paste owner address
                  </button>
                )}
              </div>

              {/* Venue Card: Jupiter */}
              <div
                className="cal-lg-card"
                data-settings-venue="jupiter"
                style={{
                  padding: 12,
                  borderColor: jupiterActive ? "rgba(196, 245, 100, 0.32)" : undefined,
                  display: "flex",
                  flexDirection: "column",
                  gap: 8,
                }}
              >
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                  }}
                >
                  <span
                    style={{
                      fontSize: 12.5,
                      fontWeight: 650,
                      color: "#F5F7FA",
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 6,
                    }}
                  >
                    <Sparkles size={13} color={jupiterActive ? "#C4F564" : "#64D9E7"} />
                    Jupiter
                  </span>
                  <span
                    className="cal-tabular"
                    style={{
                      fontSize: 10,
                      fontWeight: 700,
                      color: jupiterBadgeColor,
                    }}
                  >
                    {jupiterStatus.badge}
                  </span>
                </div>

                <div style={{ fontSize: 10.5, color: "#8B93A1", lineHeight: 1.42 }}>
                  {jupiterStatus.description}
                </div>

                {(jupiterStatus.canTopUp || jupiterStatus.canWithdraw) && (
                  <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                    {jupiterStatus.canTopUp && (
                      <button
                        type="button"
                        className={`cal-lg-chip ${jupiterDrawer === "topup" ? "cal-lg-chip--lime" : ""}`}
                        style={{ height: 27, fontSize: 10.5 }}
                        disabled={busyAction !== null}
                        onClick={() =>
                          setJupiterDrawer((prev) => (prev === "topup" ? "none" : "topup"))
                        }
                      >
                        <ArrowDownToLine size={10} />
                        Top Up
                      </button>
                    )}

                    {jupiterStatus.canWithdraw && (
                      <button
                        type="button"
                        className={`cal-lg-chip ${jupiterDrawer === "withdraw" ? "cal-lg-chip--cyan" : ""}`}
                        style={{ height: 27, fontSize: 10.5 }}
                        disabled={busyAction !== null}
                        onClick={() => {
                          setJupiterDrawer((prev) => {
                            const next = prev === "withdraw" ? "none" : "withdraw";
                            if (next === "withdraw") {
                              setWithdrawUsdcText(
                                jupiterStatus.sessionUsdc > 0
                                  ? jupiterStatus.sessionUsdc.toFixed(2)
                                  : "",
                              );
                              setWithdrawSweepSol(jupiterStatus.sessionUsdc <= 0);
                            }
                            return next;
                          });
                        }}
                      >
                        <ArrowUpFromLine size={10} />
                        Withdraw
                      </button>
                    )}
                  </div>
                )}

                <SpringCollapse open={jupiterDrawer === "topup" && jupiterStatus.canTopUp}>
                  <div
                    style={{
                      marginTop: 2,
                      padding: 8,
                      borderRadius: 10,
                      background: "rgba(0, 0, 0, 0.36)",
                      border: "1px solid rgba(255, 255, 255, 0.08)",
                      display: "flex",
                      flexDirection: "column",
                      gap: 7,
                    }}
                  >
                    <div
                      style={{ display: "flex", alignItems: "center", gap: 4, flexWrap: "wrap" }}
                    >
                      {[0, 10, 25, 50].map((preset) => {
                        const active = Math.abs(safeTopUpUsdc - preset) < 0.001;
                        return (
                          <button
                            key={preset}
                            type="button"
                            className={`cal-lg-chip cal-tabular ${active ? "cal-lg-chip--cyan" : ""}`}
                            style={{ height: 24, padding: "0 8px", fontSize: 10.5 }}
                            onClick={() => setTopUpUsdcText(preset === 0 ? "0" : String(preset))}
                          >
                            {preset === 0 ? "Gas only" : `$${preset}`}
                          </button>
                        );
                      })}
                      <input
                        type="text"
                        inputMode="decimal"
                        aria-label="Top-up USDC amount"
                        className="cal-input cal-tabular"
                        style={{
                          flex: 1,
                          minWidth: 56,
                          height: 24,
                          fontSize: 11,
                          padding: "0 7px",
                        }}
                        placeholder="$ USDC"
                        value={topUpUsdcText}
                        onChange={(e) =>
                          setTopUpUsdcText(e.target.value.replace(/[^0-9.]/g, "").slice(0, 8))
                        }
                      />
                    </div>

                    <label
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 6,
                        fontSize: 10.5,
                        color: "#C8D0DC",
                        cursor: "pointer",
                        userSelect: "none",
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={topUpIncludeSol}
                        onChange={(e) => setTopUpIncludeSol(e.target.checked)}
                        style={{ accentColor: "#C4F564", margin: 0 }}
                      />
                      <span>Include {DEFAULT_SESSION_TOPUP_SOL_GAS} SOL gas (~1,000 txs)</span>
                    </label>

                    <button
                      type="button"
                      className="cal-pill-btn cal-btn-primary"
                      style={{ height: 30, fontSize: 11 }}
                      disabled={busyAction !== null || !topUpReadiness.ready}
                      onClick={() =>
                        void runAction(
                          "topup",
                          {
                            type: "JUPITER_TOPUP_SESSION_WALLET",
                            usdcAmount: safeTopUpUsdc,
                            includeSolGas: topUpIncludeSol,
                            solGasAmount: DEFAULT_SESSION_TOPUP_SOL_GAS,
                          },
                          (res) => {
                            if (res.jupiterTransfer) {
                              setNotice(res.jupiterTransfer.message);
                              setJupiterDrawer("none");
                            }
                          },
                        )
                      }
                    >
                      {topUpButtonLabel}
                    </button>

                    {!topUpReadiness.ready && topUpReadiness.blocker && (
                      <div style={{ fontSize: 10, color: "#F5B942", lineHeight: 1.38 }}>
                        {topUpReadiness.blocker}
                      </div>
                    )}
                  </div>
                </SpringCollapse>

                <SpringCollapse open={jupiterDrawer === "withdraw" && jupiterStatus.canWithdraw}>
                  <div
                    style={{
                      marginTop: 2,
                      padding: 8,
                      borderRadius: 10,
                      background: "rgba(0, 0, 0, 0.36)",
                      border: "1px solid rgba(255, 255, 255, 0.08)",
                      display: "flex",
                      flexDirection: "column",
                      gap: 7,
                    }}
                  >
                    <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                      <input
                        type="text"
                        inputMode="decimal"
                        aria-label="Withdraw USDC amount"
                        className="cal-input cal-tabular"
                        style={{ flex: 1, height: 26, fontSize: 11, padding: "0 8px" }}
                        placeholder="USDC amount"
                        value={withdrawUsdcText}
                        onChange={(e) =>
                          setWithdrawUsdcText(e.target.value.replace(/[^0-9.]/g, "").slice(0, 8))
                        }
                      />
                      {jupiterStatus.sessionUsdc > 0 && (
                        <button
                          type="button"
                          className="cal-lg-chip"
                          style={{ height: 26, fontSize: 10 }}
                          onClick={() => setWithdrawUsdcText(jupiterStatus.sessionUsdc.toFixed(2))}
                        >
                          Max (${jupiterStatus.sessionUsdc.toFixed(2)})
                        </button>
                      )}
                    </div>

                    <label
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 6,
                        fontSize: 10.5,
                        color: "#C8D0DC",
                        cursor: "pointer",
                        userSelect: "none",
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={withdrawSweepSol}
                        onChange={(e) => setWithdrawSweepSol(e.target.checked)}
                        style={{ accentColor: "#64D9E7", margin: 0 }}
                      />
                      <span>
                        Also sweep SOL ({jupiterStatus.sessionSol.toFixed(4)} SOL) to Main Wallet
                      </span>
                    </label>

                    <button
                      type="button"
                      className="cal-pill-btn cal-btn-primary"
                      style={{ height: 30, fontSize: 11 }}
                      disabled={busyAction !== null || !withdrawReadiness.ready}
                      onClick={() =>
                        void runAction(
                          "withdraw",
                          {
                            type: "JUPITER_WITHDRAW_SESSION_WALLET",
                            usdcAmount: safeWithdrawUsdc,
                            sweepSol: withdrawSweepSol,
                          },
                          (res) => {
                            if (res.jupiterTransfer) {
                              setNotice(res.jupiterTransfer.message);
                              setJupiterDrawer("none");
                            }
                          },
                        )
                      }
                    >
                      {busyAction === "withdraw"
                        ? "Withdrawing…"
                        : "Withdraw to Main Wallet (0 popups)"}
                    </button>

                    {!withdrawReadiness.ready && withdrawReadiness.blocker && (
                      <div style={{ fontSize: 10, color: "#F5B942", lineHeight: 1.38 }}>
                        {withdrawReadiness.blocker}
                      </div>
                    )}
                  </div>
                </SpringCollapse>
              </div>
            </div>
          )}
        </div>

        {/* Column 2: Room & Preferences */}
        <div
          className="cal-lg-card"
          style={{ padding: 12, display: "flex", flexDirection: "column", gap: 10 }}
        >
          <div style={{ fontSize: 10, fontWeight: 700, letterSpacing: "0.07em", color: "#8B93A1" }}>
            ROOM &amp; PREFERENCES
          </div>

          <input
            type="text"
            className="cal-input"
            style={{ height: 34, fontSize: 12 }}
            placeholder="Display name (optional)"
            maxLength={32}
            value={aliasDraft}
            onFocus={() => {
              aliasFocusedRef.current = true;
            }}
            onChange={(e) => setAliasDraft(e.target.value)}
            onBlur={() => {
              aliasFocusedRef.current = false;
              void onSendMessage({
                type: "UPDATE_PREFERENCES",
                patch: { displayName: aliasDraft.trim() },
              });
            }}
          />

          <GlassSwitch
            label="Share my position"
            checked={preferences.sharePosition}
            onChange={(v) =>
              void onSendMessage({ type: "UPDATE_PREFERENCES", patch: { sharePosition: v } })
            }
          />
          <GlassSwitch
            label="Hide position size"
            checked={preferences.hidePositionSize}
            onChange={(v) =>
              void onSendMessage({ type: "UPDATE_PREFERENCES", patch: { hidePositionSize: v } })
            }
          />
          <GlassSwitch
            label="Auto-follow host market"
            checked={preferences.autoFollowMarket}
            onChange={(v) =>
              void onSendMessage({ type: "UPDATE_PREFERENCES", patch: { autoFollowMarket: v } })
            }
          />
          <GlassSwitch
            label="Follow me in Live Rooms"
            description="Auto-float a draggable room overlay when switching away from Phoenix"
            checked={preferences.autoPipOnTabSwitch}
            onChange={(v) =>
              void onSendMessage({ type: "UPDATE_PREFERENCES", patch: { autoPipOnTabSwitch: v } })
            }
          />
          <GlassSwitch
            label="Keep room open if Phoenix closes"
            description="Show the floating room overlay on your active tab if you close the last Phoenix tab"
            checked={preferences.autoPipOnClose}
            onChange={(v) =>
              void onSendMessage({ type: "UPDATE_PREFERENCES", patch: { autoPipOnClose: v } })
            }
          />
        </div>
      </div>
    </div>
  );
};
