import React, { useEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  KeyRound,
  Lock,
  RefreshCw,
  ShieldCheck,
  Trash2,
  Unlock,
  Wallet,
  Zap,
} from "lucide-react";
import { MIN_OPTION2_SOL_GAS } from "../background/hybridExecutionPolicy";
import type { BackgroundResponse, UiToBackgroundMessage } from "../shared/extensionMessages";
import type { ExtensionStateSnapshot } from "../shared/roomTypes";
import { isValidSolanaAddress } from "../venues/phoenix/phoenixApi";
import { GlassSwitch } from "./liquidGlass/components";

interface SettingsSheetProps {
  snapshot: ExtensionStateSnapshot;
  onSendMessage: (
    msg: UiToBackgroundMessage,
  ) => Promise<BackgroundResponse | undefined> | Promise<unknown> | void;
  onDetectWallet?: () => Promise<string | null>;
  onClose: () => void;
}

function shortAddr(addr: string | null | undefined): string {
  if (!addr) return "Not connected";
  if (addr.length <= 12) return addr;
  return `${addr.slice(0, 4)}…${addr.slice(-4)}`;
}

/**
 * Unified Settings sheet (tucked cleanly behind the single gear icon):
 * 1. Wallet & 1-Click Trading (no "Option 1 / Option 2" engineering jargon)
 * 2. Room & Extension Preferences (Display name, Privacy, Auto-PiP)
 * 3. Collapsible Advanced fold (Custom Solana RPC & Jupiter API Key)
 */
export const SettingsSheet: React.FC<SettingsSheetProps> = ({
  snapshot,
  onSendMessage,
  onDetectWallet,
  onClose,
}) => {
  const { preferences, pipWallet } = snapshot;

  const [createMode, setCreateMode] = useState<"generate" | "import">("generate");
  const [passphrase, setPassphrase] = useState("");
  const [importSecret, setImportSecret] = useState("");
  const [exportPassphrase, setExportPassphrase] = useState("");
  const [showExportBox, setShowExportBox] = useState(false);
  const [exportedSecret, setExportedSecret] = useState<string | null>(null);
  const [confirmWipe, setConfirmWipe] = useState(false);
  const [copiedKey, setCopiedKey] = useState<"pub" | "sec" | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [aliasDraft, setAliasDraft] = useState(preferences.displayName);
  const [walletDraft, setWalletDraft] = useState(preferences.walletAddress);
  const [rpcDraft, setRpcDraft] = useState(preferences.solanaRpcUrl);
  const [jupKeyDraft, setJupKeyDraft] = useState(preferences.jupiterApiKey);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [manualWalletOpen, setManualWalletOpen] = useState(false);

  const aliasFocusedRef = useRef(false);
  const walletFocusedRef = useRef(false);
  const jupKeyFocusedRef = useRef(false);

  useEffect(() => {
    if (!aliasFocusedRef.current) setAliasDraft(preferences.displayName);
  }, [preferences.displayName]);

  useEffect(() => {
    if (!walletFocusedRef.current) setWalletDraft(preferences.walletAddress);
  }, [preferences.walletAddress]);

  useEffect(() => {
    if (!jupKeyFocusedRef.current) setJupKeyDraft(preferences.jupiterApiKey);
  }, [preferences.jupiterApiKey]);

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

  const handleDetectWallet = async () => {
    if (!onDetectWallet) return;
    setError(null);
    const detected = await onDetectWallet();
    if (detected && isValidSolanaAddress(detected)) {
      setWalletDraft(detected);
      await onSendMessage({ type: "LINK_WALLET", walletAddress: detected });
      setNotice(`Linked ${shortAddr(detected)} from page.`);
    } else {
      setError("Connect Phantom or Solflare on phoenix.trade first.");
    }
  };

  const solLow =
    pipWallet.configured &&
    pipWallet.solBalance !== null &&
    pipWallet.solBalance < MIN_OPTION2_SOL_GAS;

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

        <button
          type="button"
          className="cal-lg-icon-btn"
          title="Refresh balances & delegation"
          disabled={busyAction !== null}
          onClick={() =>
            void runAction("refresh", { type: "PIP_WALLET_REFRESH_STATUS" }, () => {
              setNotice("Synced balances & delegation.");
            })
          }
        >
          <RefreshCw size={12} />
        </button>
      </div>

      {/* Feedback Banner */}
      {(error || (!busyAction && pipWallet.checkError)) && (
        <div
          style={{
            padding: "8px 10px",
            borderRadius: 12,
            background: "rgba(255, 118, 107, 0.1)",
            border: "1px solid rgba(255, 118, 107, 0.45)",
            color: "#FF766B",
            fontSize: 11,
          }}
        >
          {error || pipWallet.checkError}
        </div>
      )}
      {notice && (
        <div
          style={{
            padding: "8px 10px",
            borderRadius: 12,
            background: "rgba(196, 245, 100, 0.1)",
            border: "1px solid rgba(196, 245, 100, 0.36)",
            color: "#C4F564",
            fontSize: 11,
          }}
        >
          {notice}
        </div>
      )}

      {/* Group 1: Wallet & 1-Click Trading */}
      <div className="cal-lg-card" style={{ padding: 12, display: "flex", flexDirection: "column", gap: 10 }}>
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
            <Zap size={11} color="#C4F564" />
            WALLET &amp; 1-CLICK TRADING
          </span>
        </div>

        {/* Main Browser Wallet Row */}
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
            <div style={{ fontSize: 10, color: "#8B93A1", display: "flex", alignItems: "center", gap: 4 }}>
              <Wallet size={10} />
              Main Wallet
            </div>
            <div className="cal-tabular" style={{ fontSize: 12, fontWeight: 600, marginTop: 1 }}>
              {preferences.walletAddress ? shortAddr(preferences.walletAddress) : "Not connected"}
            </div>
          </div>
          <div style={{ display: "flex", gap: 5, flexShrink: 0 }}>
            {onDetectWallet && (
              <button
                type="button"
                className="cal-lg-chip"
                onClick={() => void handleDetectWallet()}
              >
                Detect
              </button>
            )}
            <button
              type="button"
              className="cal-lg-chip"
              disabled={busyAction !== null}
              onClick={() =>
                void runAction("connect", { type: "CONNECT_WALLET_VIA_SIGNER" }, (res) => {
                  if (res.walletAddress) setNotice(`Connected ${shortAddr(res.walletAddress)}.`);
                })
              }
            >
              {busyAction === "connect" ? "…" : preferences.walletAddress ? "Reconnect" : "Connect"}
            </button>
          </div>
        </div>

        {/* Optional paste read-only address toggle */}
        <div style={{ display: "flex", justifyContent: "flex-end", marginTop: -4 }}>
          <button
            type="button"
            className="cal-btn-ghost"
            style={{ fontSize: 10, padding: "2px 4px", color: "#8B93A1" }}
            onClick={() => setManualWalletOpen((v) => !v)}
          >
            {manualWalletOpen ? "Hide manual address" : "Paste read-only address"}
          </button>
        </div>

        {manualWalletOpen && (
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
        )}

        {/* 1-Click Session Key Vault */}
        <div
          style={{
            padding: "10px",
            borderRadius: 12,
            background: "rgba(0, 0, 0, 0.32)",
            border: `1px solid ${pipWallet.unlocked ? "rgba(196, 245, 100, 0.34)" : "rgba(255, 255, 255, 0.08)"}`,
            display: "flex",
            flexDirection: "column",
            gap: 8,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
            <span style={{ fontSize: 12, fontWeight: 600, display: "inline-flex", alignItems: "center", gap: 5 }}>
              <KeyRound size={12} color={pipWallet.unlocked ? "#C4F564" : "#8B93A1"} />
              1-Click Session Key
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
              {!pipWallet.configured ? "Off" : pipWallet.unlocked ? "Active" : "Locked"}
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

              <input
                type="password"
                className="cal-input"
                style={{ height: 32, fontSize: 11 }}
                placeholder="Passphrase (min 6 chars)"
                value={passphrase}
                onChange={(e) => setPassphrase(e.target.value)}
              />

              <button
                type="button"
                className="cal-pill-btn cal-btn-primary"
                style={{ height: 32, fontSize: 12 }}
                disabled={busyAction !== null || passphrase.length < 6}
                onClick={() =>
                  void runAction(
                    "create",
                    {
                      type: "PIP_WALLET_CREATE_OR_IMPORT",
                      passphrase,
                      ...(createMode === "import" ? { secretKeyRaw: importSecret } : {}),
                    },
                    (res) => {
                      setPassphrase("");
                      setImportSecret("");
                      setNotice(`Session key ready: ${shortAddr(res.pipWallet?.publicKey)}.`);
                    },
                  )
                }
              >
                {busyAction === "create"
                  ? "Encrypting…"
                  : createMode === "generate"
                    ? "Enable 1-Click Key"
                    : "Import & Unlock"}
              </button>
            </div>
          ) : (
            <>
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  padding: "6px 8px",
                  borderRadius: 9,
                  background: "rgba(255, 255, 255, 0.04)",
                }}
              >
                <span className="cal-tabular" style={{ fontSize: 11, color: "#E5E8EE" }}>
                  {shortAddr(pipWallet.publicKey)}
                </span>
                <button
                  type="button"
                  className="cal-btn-ghost"
                  onClick={() => pipWallet.publicKey && void copyValue(pipWallet.publicKey, "pub")}
                  style={{
                    fontSize: 10,
                    padding: "2px 6px",
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 4,
                    color: copiedKey === "pub" ? "#C4F564" : "#64D9E7",
                  }}
                >
                  {copiedKey === "pub" ? <Check size={10} /> : <Copy size={10} />}
                  {copiedKey === "pub" ? "Copied" : "Copy address"}
                </button>
              </div>

              <div
                className="cal-tabular"
                style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6, fontSize: 11 }}
              >
                <div style={{ padding: "6px 8px", borderRadius: 9, background: "rgba(255,255,255,0.04)" }}>
                  <div style={{ fontSize: 9, color: "#8B93A1" }}>SOL Gas</div>
                  <strong style={{ color: solLow ? "#F5B942" : "#F5F7FA" }}>
                    {pipWallet.solBalance !== null ? `${pipWallet.solBalance.toFixed(4)} SOL` : "—"}
                  </strong>
                </div>
                <div style={{ padding: "6px 8px", borderRadius: 9, background: "rgba(255,255,255,0.04)" }}>
                  <div style={{ fontSize: 9, color: "#8B93A1" }}>USDC (5m)</div>
                  <strong style={{ color: (pipWallet.usdcBalance ?? 0) >= 5 ? "#C4F564" : "#F5F7FA" }}>
                    {pipWallet.usdcBalance !== null ? `$${pipWallet.usdcBalance.toFixed(2)}` : "—"}
                  </strong>
                </div>
              </div>

              {!pipWallet.unlocked ? (
                <div style={{ display: "flex", gap: 6 }}>
                  <input
                    type="password"
                    className="cal-input"
                    style={{ flex: 1, height: 32, fontSize: 11 }}
                    placeholder="Passphrase to unlock"
                    value={passphrase}
                    onChange={(e) => setPassphrase(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && passphrase) {
                        void runAction("unlock", { type: "PIP_WALLET_UNLOCK", passphrase }, () => {
                          setPassphrase("");
                          setNotice("1-Click key unlocked.");
                        });
                      }
                    }}
                  />
                  <button
                    type="button"
                    className="cal-pill-btn cal-btn-primary"
                    style={{ height: 32, padding: "0 12px", fontSize: 11 }}
                    disabled={busyAction !== null || !passphrase}
                    onClick={() =>
                      void runAction("unlock", { type: "PIP_WALLET_UNLOCK", passphrase }, () => {
                        setPassphrase("");
                        setNotice("1-Click key unlocked.");
                      })
                    }
                  >
                    <Unlock size={11} />
                    Unlock
                  </button>
                </div>
              ) : (
                <div
                  style={{
                    padding: "8px 9px",
                    borderRadius: 10,
                    background: "rgba(255, 255, 255, 0.04)",
                    border: `1px solid ${pipWallet.phoenixDelegated ? "rgba(196, 245, 100, 0.34)" : "rgba(255,255,255,0.08)"}`,
                    display: "flex",
                    flexDirection: "column",
                    gap: 6,
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                    <span style={{ fontSize: 11, fontWeight: 600, display: "inline-flex", alignItems: "center", gap: 4 }}>
                      <ShieldCheck size={12} color={pipWallet.phoenixDelegated ? "#C4F564" : "#64D9E7"} />
                      Phoenix Trade Authority
                    </span>
                    <span
                      style={{
                        fontSize: 10,
                        fontWeight: 700,
                        color: pipWallet.phoenixDelegated ? "#C4F564" : "#F5B942",
                      }}
                    >
                      {pipWallet.phoenixDelegated ? "Authorized" : "Pending"}
                    </span>
                  </div>
                  {!pipWallet.phoenixDelegated ? (
                    <button
                      type="button"
                      className="cal-pill-btn cal-btn-primary"
                      style={{ height: 30, fontSize: 11 }}
                      disabled={busyAction !== null}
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
                      {busyAction === "delegate" ? "Approve in Wallet…" : "Authorize Phoenix 1-Click"}
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="cal-lg-chip"
                      style={{ height: 28, color: "#FF766B", borderColor: "rgba(255,118,107,0.34)" }}
                      disabled={busyAction !== null}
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
                      {busyAction === "revoke" ? "Revoking…" : "Revoke Trade Authority"}
                    </button>
                  )}
                </div>
              )}

              <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                {pipWallet.unlocked && (
                  <button
                    type="button"
                    className="cal-lg-chip"
                    disabled={busyAction !== null}
                    onClick={() =>
                      void runAction("lock", { type: "PIP_WALLET_LOCK" }, () => {
                        setExportedSecret(null);
                        setNotice("Session key locked.");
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
                  onClick={() => {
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
                        setNotice("Session key wiped.");
                      })
                    }
                  >
                    Confirm Wipe
                  </button>
                )}
              </div>

              {showExportBox && (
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
                    <div style={{ display: "flex", gap: 6 }}>
                      <input
                        type="password"
                        className="cal-input"
                        style={{ flex: 1, height: 28, fontSize: 11 }}
                        placeholder="Passphrase to reveal"
                        value={exportPassphrase}
                        onChange={(e) => setExportPassphrase(e.target.value)}
                      />
                      <button
                        type="button"
                        className="cal-lg-chip cal-lg-chip--lime"
                        disabled={busyAction !== null || !exportPassphrase}
                        onClick={() =>
                          void runAction(
                            "export",
                            { type: "PIP_WALLET_EXPORT", passphrase: exportPassphrase },
                            (res) => {
                              setExportPassphrase("");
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
              )}
            </>
          )}
        </div>
      </div>

      {/* Group 2: Room & Preferences */}
      <div className="cal-lg-card" style={{ padding: 12, display: "flex", flexDirection: "column", gap: 10 }}>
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
          onChange={(v) => void onSendMessage({ type: "UPDATE_PREFERENCES", patch: { sharePosition: v } })}
        />
        <GlassSwitch
          label="Hide position size"
          checked={preferences.hidePositionSize}
          onChange={(v) => void onSendMessage({ type: "UPDATE_PREFERENCES", patch: { hidePositionSize: v } })}
        />
        <GlassSwitch
          label="Auto-follow host market"
          checked={preferences.autoFollowMarket}
          onChange={(v) => void onSendMessage({ type: "UPDATE_PREFERENCES", patch: { autoFollowMarket: v } })}
        />
        <GlassSwitch
          label="Follow me in Live Rooms"
          description="Float a compact mini-bar when switching away from Phoenix"
          checked={preferences.autoPipOnTabSwitch}
          onChange={(v) => void onSendMessage({ type: "UPDATE_PREFERENCES", patch: { autoPipOnTabSwitch: v } })}
        />
        <GlassSwitch
          label="Keep room open if Phoenix closes"
          description="Pop out the mini-bar if you close the last Phoenix tab"
          checked={preferences.autoPipOnClose}
          onChange={(v) => void onSendMessage({ type: "UPDATE_PREFERENCES", patch: { autoPipOnClose: v } })}
        />
      </div>

      {/* Group 3: Collapsible Advanced */}
      <div className="cal-lg-card" style={{ padding: "9px 12px", display: "flex", flexDirection: "column", gap: 8 }}>
        <button
          type="button"
          className="cal-btn-ghost"
          onClick={() => setAdvancedOpen((v) => !v)}
          style={{
            padding: 0,
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            fontSize: 11,
            fontWeight: 600,
            color: "#8B93A1",
          }}
        >
          <span>ADVANCED (RPC &amp; API KEYS)</span>
          {advancedOpen ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
        </button>

        {advancedOpen && (
          <div style={{ display: "flex", flexDirection: "column", gap: 8, paddingTop: 2 }}>
            <div style={{ display: "flex", gap: 6 }}>
              <input
                type="url"
                className="cal-input"
                style={{ flex: 1, height: 32, fontSize: 11 }}
                placeholder="Custom Solana RPC URL (optional)"
                value={rpcDraft}
                onChange={(e) => setRpcDraft(e.target.value)}
              />
              <button
                type="button"
                className="cal-lg-chip"
                onClick={() =>
                  void runAction(
                    "rpc",
                    { type: "UPDATE_PREFERENCES", patch: { solanaRpcUrl: rpcDraft.trim() } },
                    () => setNotice("Saved RPC endpoint."),
                  )
                }
              >
                Save
              </button>
            </div>
            <input
              type="password"
              className="cal-input"
              style={{ height: 32, fontSize: 11 }}
              placeholder="Jupiter API key (optional · portal.jup.ag)"
              value={jupKeyDraft}
              onFocus={() => {
                jupKeyFocusedRef.current = true;
              }}
              onChange={(e) => setJupKeyDraft(e.target.value)}
              onBlur={() => {
                jupKeyFocusedRef.current = false;
                void onSendMessage({
                  type: "UPDATE_PREFERENCES",
                  patch: { jupiterApiKey: jupKeyDraft.trim() },
                });
              }}
            />
          </div>
        )}
      </div>
    </div>
  );
};
