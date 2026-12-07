import React, { useState } from "react";
import {
  Check,
  Copy,
  KeyRound,
  Lock,
  RefreshCw,
  ShieldCheck,
  Trash2,
  Unlock,
  Wallet,
  X,
  Zap,
} from "lucide-react";
import type {
  BackgroundResponse,
  UiToBackgroundMessage,
} from "../shared/extensionMessages";
import type { PipWalletStatusSnapshot } from "../shared/roomTypes";
import { MIN_OPTION2_SOL_GAS } from "../background/hybridExecutionPolicy";

interface PipExecutionDrawerProps {
  pipWallet: PipWalletStatusSnapshot;
  mainWallet: string;
  solanaRpcUrl: string;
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

export const PipExecutionDrawer: React.FC<PipExecutionDrawerProps> = ({
  pipWallet,
  mainWallet,
  solanaRpcUrl,
  onSendMessage,
  onClose,
}) => {
  const [createMode, setCreateMode] = useState<"generate" | "import">("generate");
  const [passphrase, setPassphrase] = useState("");
  const [importSecret, setImportSecret] = useState("");
  const [exportPassphrase, setExportPassphrase] = useState("");
  const [showExportBox, setShowExportBox] = useState(false);
  const [exportedSecret, setExportedSecret] = useState<string | null>(null);
  const [confirmWipe, setConfirmWipe] = useState(false);
  const [rpcDraft, setRpcDraft] = useState(solanaRpcUrl);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<"pub" | "sec" | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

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

  const solLow =
    pipWallet.configured &&
    pipWallet.solBalance !== null &&
    pipWallet.solBalance < MIN_OPTION2_SOL_GAS;

  return (
    <div
      className="cal-card"
      style={{
        padding: 10,
        background: "#0B0B0B",
        borderColor: "#262626",
        display: "flex",
        flexDirection: "column",
        gap: 10,
      }}
    >
      {/* Header */}
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
          <Zap size={13} color="#C4F564" />
          <span style={{ fontSize: 12, fontWeight: 700 }}>Hybrid Execution &amp; 1-Click Setup</span>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
          <button
            type="button"
            className="cal-btn-ghost"
            title="Refresh balances & Phoenix delegation status"
            disabled={busyAction !== null}
            onClick={() =>
              void runAction("refresh", { type: "PIP_WALLET_REFRESH_STATUS" }, () => {
                setNotice("Synced on-chain balances & Phoenix delegation.");
              })
            }
            style={{ padding: 4 }}
          >
            <RefreshCw size={12} />
          </button>
          <button
            type="button"
            className="cal-btn-ghost"
            title="Close setup"
            onClick={onClose}
            style={{ padding: 4 }}
          >
            <X size={13} />
          </button>
        </div>
      </div>

      {/* How Hybrid Works */}
      <div style={{ fontSize: 10, color: "#8B8D89", lineHeight: 1.45 }}>
        <strong style={{ color: "#C4F564" }}>Option 2 (1-Click):</strong> Instant local signing when
        Phoenix delegation or Jupiter USDC top-up is ready.{" "}
        <strong style={{ color: "#64D9E7" }}>Option 1 (Default):</strong> Automatically falls back to
        your browser wallet whenever unconfigured, locked, or unfunded.
      </div>

      {/* 1. Main Wallet (Option 1 Fallback + Phoenix Owner) */}
      <div
        style={{
          padding: "8px 9px",
          borderRadius: 10,
          background: "#121212",
          border: "1px solid #1F1F1F",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
        }}
      >
        <div style={{ minWidth: 0 }}>
          <div style={{ fontSize: 10, color: "#8B8D89", display: "flex", alignItems: "center", gap: 4 }}>
            <Wallet size={10} />
            Main Wallet (Option 1 &amp; Phoenix Owner)
          </div>
          <div className="cal-tabular" style={{ fontSize: 11, fontWeight: 600, marginTop: 2 }}>
            {mainWallet ? shortAddr(mainWallet) : "Not linked yet"}
          </div>
        </div>
        <button
          type="button"
          className="cal-pill-btn cal-btn-outline"
          disabled={busyAction !== null}
          onClick={() =>
            void runAction("connect", { type: "CONNECT_WALLET_VIA_SIGNER" }, (res) => {
              if (res.walletAddress) {
                setNotice(`Connected main wallet ${shortAddr(res.walletAddress)}.`);
              }
            })
          }
          style={{ height: 26, padding: "0 10px", fontSize: 10, fontWeight: 600, flexShrink: 0 }}
        >
          {busyAction === "connect" ? "Connecting…" : mainWallet ? "Reconnect" : "Connect"}
        </button>
      </div>

      {/* 2. Encrypted Local PiP Session / Quick Wallet */}
      <div
        style={{
          padding: "9px 10px",
          borderRadius: 10,
          background: "#121212",
          border: `1px solid ${pipWallet.unlocked ? "rgba(196,245,100,0.3)" : "#1F1F1F"}`,
          display: "flex",
          flexDirection: "column",
          gap: 8,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
          <span style={{ fontSize: 11, fontWeight: 700, display: "inline-flex", alignItems: "center", gap: 5 }}>
            <KeyRound size={12} color={pipWallet.unlocked ? "#C4F564" : "#8B8D89"} />
            PiP Session / Quick Wallet
          </span>
          <span
            style={{
              fontSize: 10,
              fontWeight: 700,
              color: !pipWallet.configured
                ? "#8B8D89"
                : pipWallet.unlocked
                  ? "#C4F564"
                  : "#F5B942",
            }}
          >
            {!pipWallet.configured ? "Not set up" : pipWallet.unlocked ? "Unlocked" : "Locked"}
          </span>
        </div>

        {!pipWallet.configured ? (
          <div style={{ display: "flex", flexDirection: "column", gap: 7 }}>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 4 }}>
              {(["generate", "import"] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setCreateMode(m)}
                  style={{
                    height: 24,
                    borderRadius: 7,
                    border: `1px solid ${createMode === m ? "#C4F564" : "#252525"}`,
                    background: createMode === m ? "rgba(196,245,100,0.12)" : "#181818",
                    color: createMode === m ? "#C4F564" : "#A3A3A3",
                    fontSize: 10,
                    fontWeight: 600,
                  }}
                >
                  {m === "generate" ? "Generate New Key" : "Import Secret Key"}
                </button>
              ))}
            </div>

            {createMode === "import" && (
              <input
                type="password"
                className="cal-input"
                style={{ height: 32, fontSize: 11, padding: "0 9px" }}
                placeholder="Base58 or JSON byte-array private key"
                value={importSecret}
                onChange={(e) => setImportSecret(e.target.value)}
              />
            )}

            <input
              type="password"
              className="cal-input"
              style={{ height: 32, fontSize: 11, padding: "0 9px" }}
              placeholder="Encryption passphrase (min 6 chars)"
              value={passphrase}
              onChange={(e) => setPassphrase(e.target.value)}
            />

            <button
              type="button"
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
                    setNotice(
                      `Encrypted PiP wallet ready: ${shortAddr(res.pipWallet?.publicKey)}.`,
                    );
                  },
                )
              }
              style={{
                height: 32,
                borderRadius: 999,
                border: "none",
                background: "#C4F564",
                color: "#0A0A0A",
                fontWeight: 700,
                fontSize: 11,
                opacity: passphrase.length < 6 ? 0.5 : 1,
              }}
            >
              {busyAction === "create"
                ? "Encrypting…"
                : createMode === "generate"
                  ? "Create & Unlock PiP Wallet"
                  : "Import & Unlock PiP Wallet"}
            </button>
          </div>
        ) : (
          <>
            {/* Address + Copy + Balances */}
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 6,
                padding: "6px 8px",
                borderRadius: 8,
                background: "#181818",
              }}
            >
              <span className="cal-tabular" style={{ fontSize: 11, color: "#E5E5E5" }}>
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
                {copiedKey === "pub" ? "Copied" : "Copy to Top Up"}
              </button>
            </div>

            <div
              className="cal-tabular"
              style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6, fontSize: 11 }}
            >
              <div style={{ padding: "6px 8px", borderRadius: 8, background: "#161616" }}>
                <div style={{ fontSize: 9, color: "#8B8D89" }}>SOL (Gas)</div>
                <strong style={{ color: solLow ? "#F5B942" : "#F5F5F5" }}>
                  {pipWallet.solBalance !== null ? `${pipWallet.solBalance.toFixed(4)} SOL` : "—"}
                </strong>
              </div>
              <div style={{ padding: "6px 8px", borderRadius: 8, background: "#161616" }}>
                <div style={{ fontSize: 9, color: "#8B8D89" }}>USDC (Jupiter 5m)</div>
                <strong style={{ color: (pipWallet.usdcBalance ?? 0) >= 5 ? "#C4F564" : "#F5F5F5" }}>
                  {pipWallet.usdcBalance !== null ? `$${pipWallet.usdcBalance.toFixed(2)}` : "—"}
                </strong>
              </div>
            </div>

            <div style={{ fontSize: 10, color: "#737373", lineHeight: 1.4 }}>
              Send ~0.005 SOL for gas (+ USDC if you want 1-click Jupiter 5m bets) to the address
              above. Until funded, trades automatically default to Option 1.
            </div>

            {/* Unlock box if currently locked */}
            {!pipWallet.unlocked ? (
              <div style={{ display: "flex", gap: 6 }}>
                <input
                  type="password"
                  className="cal-input"
                  style={{ flex: 1, height: 32, fontSize: 11, padding: "0 9px" }}
                  placeholder="Enter passphrase to unlock"
                  value={passphrase}
                  onChange={(e) => setPassphrase(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && passphrase) {
                      void runAction("unlock", { type: "PIP_WALLET_UNLOCK", passphrase }, () => {
                        setPassphrase("");
                        setNotice("PiP wallet unlocked for this Chrome session.");
                      });
                    }
                  }}
                />
                <button
                  type="button"
                  disabled={busyAction !== null || !passphrase}
                  onClick={() =>
                    void runAction("unlock", { type: "PIP_WALLET_UNLOCK", passphrase }, () => {
                      setPassphrase("");
                      setNotice("PiP wallet unlocked for this Chrome session.");
                    })
                  }
                  style={{
                    height: 32,
                    padding: "0 12px",
                    borderRadius: 999,
                    border: "none",
                    background: "#C4F564",
                    color: "#0A0A0A",
                    fontSize: 11,
                    fontWeight: 700,
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 4,
                  }}
                >
                  <Unlock size={11} />
                  Unlock
                </button>
              </div>
            ) : (
              /* Phoenix Delegated Session Key Section */
              <div
                style={{
                  padding: "8px 9px",
                  borderRadius: 9,
                  background: "#161616",
                  border: `1px solid ${pipWallet.phoenixDelegated ? "rgba(196,245,100,0.35)" : "#242424"}`,
                  display: "flex",
                  flexDirection: "column",
                  gap: 6,
                }}
              >
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                  <span style={{ fontSize: 11, fontWeight: 600, display: "inline-flex", alignItems: "center", gap: 4 }}>
                    <ShieldCheck size={12} color={pipWallet.phoenixDelegated ? "#C4F564" : "#64D9E7"} />
                    Phoenix Delegated Key
                  </span>
                  <span
                    style={{
                      fontSize: 10,
                      fontWeight: 700,
                      color: pipWallet.phoenixDelegated ? "#C4F564" : "#F5B942",
                    }}
                  >
                    {pipWallet.phoenixDelegated ? "Authorized" : "Not authorized"}
                  </span>
                </div>
                <div style={{ fontSize: 10, color: "#8B8D89", lineHeight: 1.4 }}>
                  Grants trade-only <code>positionAuthority</code> on your Phoenix account. Cannot
                  withdraw collateral.
                </div>
                <div style={{ display: "flex", gap: 6 }}>
                  {!pipWallet.phoenixDelegated ? (
                    <button
                      type="button"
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
                      style={{
                        flex: 1,
                        height: 30,
                        borderRadius: 999,
                        border: "none",
                        background: "#C4F564",
                        color: "#0A0A0A",
                        fontWeight: 700,
                        fontSize: 11,
                      }}
                    >
                      {busyAction === "delegate"
                        ? "Approve in Main Wallet…"
                        : "Authorize Phoenix 1-Click Key"}
                    </button>
                  ) : (
                    <button
                      type="button"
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
                      className="cal-pill-btn cal-btn-outline"
                      style={{
                        flex: 1,
                        height: 28,
                        fontSize: 11,
                        color: "#FF766B",
                        borderColor: "rgba(255,118,107,0.4)",
                      }}
                    >
                      {busyAction === "revoke" ? "Revoking…" : "Revoke Delegation On-Chain"}
                    </button>
                  )}
                </div>
              </div>
            )}

            {/* Lock / Export / Wipe Utility Bar */}
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
              {pipWallet.unlocked && (
                <button
                  type="button"
                  className="cal-pill-btn cal-btn-outline"
                  disabled={busyAction !== null}
                  onClick={() =>
                    void runAction("lock", { type: "PIP_WALLET_LOCK" }, () => {
                      setExportedSecret(null);
                      setNotice("PiP wallet locked. Trades will default to Option 1.");
                    })
                  }
                  style={{ height: 26, padding: "0 10px", fontSize: 10, display: "inline-flex", alignItems: "center", gap: 4 }}
                >
                  <Lock size={10} />
                  Lock
                </button>
              )}
              <button
                type="button"
                className="cal-pill-btn cal-btn-outline"
                onClick={() => {
                  setShowExportBox((v) => !v);
                  setExportedSecret(null);
                }}
                style={{ height: 26, padding: "0 10px", fontSize: 10 }}
              >
                Export Key
              </button>
              {!confirmWipe ? (
                <button
                  type="button"
                  className="cal-pill-btn cal-btn-outline"
                  onClick={() => setConfirmWipe(true)}
                  style={{
                    height: 26,
                    padding: "0 10px",
                    fontSize: 10,
                    color: "#FF766B",
                    borderColor: "rgba(255,118,107,0.35)",
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 4,
                  }}
                >
                  <Trash2 size={10} />
                  Wipe
                </button>
              ) : (
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() =>
                    void runAction("wipe", { type: "PIP_WALLET_WIPE" }, () => {
                      setConfirmWipe(false);
                      setExportedSecret(null);
                      setNotice("Local PiP wallet wiped from browser storage.");
                    })
                  }
                  style={{
                    height: 26,
                    padding: "0 10px",
                    borderRadius: 999,
                    border: "none",
                    background: "#FF766B",
                    color: "#0A0A0A",
                    fontSize: 10,
                    fontWeight: 700,
                  }}
                >
                  Confirm Wipe Key
                </button>
              )}
            </div>

            {showExportBox && (
              <div
                style={{
                  padding: 8,
                  borderRadius: 8,
                  background: "#161616",
                  border: "1px solid #2A2A2A",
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
                      style={{ flex: 1, height: 28, fontSize: 11, padding: "0 8px" }}
                      placeholder="Confirm passphrase to export"
                      value={exportPassphrase}
                      onChange={(e) => setExportPassphrase(e.target.value)}
                    />
                    <button
                      type="button"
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
                      style={{
                        height: 28,
                        padding: "0 10px",
                        borderRadius: 999,
                        border: "none",
                        background: "#F5B942",
                        color: "#0A0A0A",
                        fontSize: 10,
                        fontWeight: 700,
                      }}
                    >
                      Reveal
                    </button>
                  </div>
                ) : (
                  <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
                    <div style={{ fontSize: 10, color: "#F5B942" }}>
                      Keep this Phantom-compatible Base58 key private:
                    </div>
                    <div
                      className="cal-tabular"
                      style={{
                        fontSize: 10,
                        wordBreak: "break-all",
                        background: "#0B0B0B",
                        padding: 6,
                        borderRadius: 6,
                        color: "#E5E5E5",
                      }}
                    >
                      {exportedSecret}
                    </div>
                    <div style={{ display: "flex", gap: 6 }}>
                      <button
                        type="button"
                        className="cal-pill-btn cal-btn-outline"
                        onClick={() => void copyValue(exportedSecret, "sec")}
                        style={{ height: 24, padding: "0 9px", fontSize: 10 }}
                      >
                        {copiedKey === "sec" ? "Copied!" : "Copy Secret"}
                      </button>
                      <button
                        type="button"
                        className="cal-pill-btn cal-btn-outline"
                        onClick={() => {
                          setExportedSecret(null);
                          setShowExportBox(false);
                        }}
                        style={{ height: 24, padding: "0 9px", fontSize: 10 }}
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

      {/* 3. Optional Custom Solana RPC URL */}
      <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
        <input
          type="url"
          className="cal-input"
          style={{ flex: 1, height: 28, fontSize: 10, padding: "0 8px" }}
          placeholder="Custom Solana RPC URL (defaults to Calovan RPC)"
          value={rpcDraft}
          onChange={(e) => setRpcDraft(e.target.value)}
        />
        <button
          type="button"
          className="cal-pill-btn cal-btn-outline"
          disabled={busyAction !== null}
          onClick={() =>
            void runAction(
              "rpc",
              { type: "UPDATE_PREFERENCES", patch: { solanaRpcUrl: rpcDraft.trim() } },
              () => setNotice("Saved Solana RPC endpoint."),
            )
          }
          style={{ height: 28, padding: "0 10px", fontSize: 10 }}
        >
          Save RPC
        </button>
      </div>

      {/* Status & Error */}
      {(error || (!busyAction && pipWallet.checkError)) && (
        <div
          style={{
            padding: "6px 8px",
            borderRadius: 8,
            background: "rgba(255,118,107,0.1)",
            border: "1px solid #FF766B",
            color: "#FF766B",
            fontSize: 10,
          }}
        >
          {error || pipWallet.checkError}
        </div>
      )}
      {notice && (
        <div
          style={{
            padding: "6px 8px",
            borderRadius: 8,
            background: "rgba(196,245,100,0.08)",
            border: "1px solid rgba(196,245,100,0.4)",
            color: "#C4F564",
            fontSize: 10,
          }}
        >
          {notice}
        </div>
      )}
    </div>
  );
};
