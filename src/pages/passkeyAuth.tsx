import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { AlertCircle, Check, CheckCircle2, Copy, Fingerprint } from "lucide-react";
import type {
  BackgroundResponse,
  PasskeyAuthAction,
  PendingPasskeyAuthRequest,
  UiToBackgroundMessage,
} from "../shared/extensionMessages";
import { createVaultPasskey, verifyVaultPasskey } from "../shared/passkeyClient";
import "../styles/calovan.css";
import { CalovanLogo } from "../ui/CalovanLogo";

function sendBg(msg: UiToBackgroundMessage): Promise<BackgroundResponse> {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage(msg, (res: BackgroundResponse | undefined) => {
      if (chrome.runtime.lastError) {
        resolve({ ok: false, error: chrome.runtime.lastError.message || "Extension unavailable." });
        return;
      }
      resolve(res ?? { ok: false, error: "No response from background service." });
    });
  });
}

function getRequestIdFromUrl(): string {
  try {
    return new URLSearchParams(window.location.search).get("req")?.trim() ?? "";
  } catch {
    return "";
  }
}

function copyForAction(action: PasskeyAuthAction): {
  title: string;
  subtitle: string;
  button: string;
  doneTitle: string;
  doneSubtitle: string;
} {
  switch (action) {
    case "create":
      return {
        title: "Create 1-Click key with Passkey",
        subtitle:
          "Use Touch ID, Face ID, Windows Hello, or a security key to protect your 1-Click session key — no passphrase to remember.",
        button: "Continue with Passkey",
        doneTitle: "1-Click key ready",
        doneSubtitle: "Protected with your Passkey and unlocked for this browser session.",
      };
    case "import":
      return {
        title: "Protect imported key with Passkey",
        subtitle:
          "Verify with your device Passkey to protect and unlock your imported Solana session key locally (uses hardware PRF key derivation where supported).",
        button: "Import with Passkey",
        doneTitle: "Key imported & unlocked",
        doneSubtitle: "Protected with your Passkey and ready for 1-Click trading.",
      };
    case "export":
      return {
        title: "Verify Passkey to reveal key",
        subtitle:
          "Confirm your identity with your Passkey before revealing your 1-Click session private key.",
        button: "Verify with Passkey",
        doneTitle: "Private key revealed",
        doneSubtitle: "Keep this Base58 secret key private. Close this window once copied.",
      };
    case "unlock":
    default:
      return {
        title: "Unlock 1-Click Session Key",
        subtitle:
          "Tap Touch ID, Face ID, Windows Hello, or your security key to unlock 1-Click trading.",
        button: "Unlock with Passkey",
        doneTitle: "1-Click key unlocked",
        doneSubtitle: "You can return to Calovan and trade immediately.",
      };
  }
}

function PasskeyAuthApp() {
  const [pendingReq, setPendingReq] = useState<PendingPasskeyAuthRequest | null>(null);
  const [loadingReq, setLoadingReq] = useState(true);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<"ready" | "done" | "error">("ready");
  const [error, setError] = useState<string | null>(null);
  const [revealedSecret, setRevealedSecret] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    const reqId = getRequestIdFromUrl();
    if (!reqId) {
      setError("Missing passkey verification request. Close this window and retry from Settings.");
      setStatus("error");
      setLoadingReq(false);
      return;
    }

    void sendBg({ type: "PASSKEY_AUTH_GET_PENDING", requestId: reqId }).then((res) => {
      if (res.ok && res.pendingPasskeyAuth) {
        setPendingReq(res.pendingPasskeyAuth);
      } else {
        setError(
          !res.ok
            ? res.error
            : "This passkey request expired. Close this window and try again from Settings.",
        );
        setStatus("error");
      }
      setLoadingReq(false);
    });
  }, []);

  const runPasskey = async () => {
    if (!pendingReq || busy) return;
    setBusy(true);
    setError(null);

    try {
      if (pendingReq.action === "create" || pendingReq.action === "import") {
        const passkey = await createVaultPasskey({ walletLabel: pendingReq.walletLabel });
        const res = await sendBg({
          type: "PIP_WALLET_CREATE_OR_IMPORT_PASSKEY",
          passkey,
          ...(pendingReq.action === "import" && pendingReq.secretKeyRaw
            ? { secretKeyRaw: pendingReq.secretKeyRaw }
            : {}),
        });
        if (!res.ok) {
          throw new Error(res.error);
        }
        setStatus("done");
        window.setTimeout(() => window.close(), 900);
        return;
      }

      const prepRes = await sendBg({ type: "PIP_WALLET_PASSKEY_PREPARE" });
      if (!prepRes.ok || !prepRes.passkeyChallenge) {
        throw new Error(!prepRes.ok ? prepRes.error : "Could not prepare passkey challenge.");
      }

      const proof = await verifyVaultPasskey(prepRes.passkeyChallenge);

      if (pendingReq.action === "export") {
        const expRes = await sendBg({ type: "PIP_WALLET_EXPORT_PASSKEY", proof });
        if (!expRes.ok || !expRes.exportedSecret) {
          throw new Error(!expRes.ok ? expRes.error : "Could not export session key.");
        }
        setRevealedSecret(expRes.exportedSecret.secretKeyBase58);
        setStatus("done");
        return;
      }

      const unlockRes = await sendBg({ type: "PIP_WALLET_UNLOCK_PASSKEY", proof });
      if (!unlockRes.ok) {
        throw new Error(unlockRes.error);
      }
      setStatus("done");
      window.setTimeout(() => window.close(), 850);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Passkey verification failed.");
      setStatus("ready");
    } finally {
      setBusy(false);
    }
  };

  const copySecret = async () => {
    if (!revealedSecret) return;
    try {
      await navigator.clipboard.writeText(revealedSecret);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1_600);
    } catch {}
  };

  const copy = copyForAction(pendingReq?.action ?? "unlock");

  return (
    <div
      className="cal-flat-stage"
      data-calovan-theme="flat"
      style={{
        minHeight: "100vh",
        display: "flex",
        flexDirection: "column",
        justifyContent: "center",
        alignItems: "center",
        padding: 18,
      }}
    >
      <div
        className="cal-lg-card"
        style={{
          width: "100%",
          maxWidth: 380,
          padding: "22px 20px 20px",
          display: "flex",
          flexDirection: "column",
          gap: 14,
          textAlign: "center",
        }}
      >
        <div style={{ display: "inline-flex", alignItems: "center", justifyContent: "center", gap: 7 }}>
          <CalovanLogo size={18} framed={false} />
          <span style={{ fontSize: 14, fontWeight: 700, letterSpacing: "-0.02em", color: "#FFFFFF" }}>
            Calovan
          </span>
        </div>

        <div
          style={{
            width: 52,
            height: 52,
            borderRadius: 999,
            margin: "2px auto 0",
            background:
              status === "done"
                ? "#C4F564"
                : status === "error"
                  ? "rgba(255,118,107,0.14)"
                  : "#172111",
            border:
              status === "done"
                ? "1px solid #C4F564"
                : status === "error"
                  ? "1px solid rgba(255,118,107,0.4)"
                  : "1px solid rgba(196,245,100,0.34)",
            color: status === "done" ? "#070A06" : status === "error" ? "#FF766B" : "#C4F564",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          {status === "done" ? (
            <CheckCircle2 size={24} />
          ) : status === "error" ? (
            <AlertCircle size={24} />
          ) : (
            <Fingerprint size={25} />
          )}
        </div>

        {loadingReq ? (
          <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 8 }}>
            <span className="cal-shimmer" style={{ width: "70%", height: 18, borderRadius: 6 }} />
            <span className="cal-shimmer cal-shimmer--soft" style={{ width: "90%", height: 12, borderRadius: 4 }} />
            <span className="cal-shimmer cal-shimmer--soft" style={{ width: "68%", height: 12, borderRadius: 4 }} />
          </div>
        ) : (
          <>
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              <h1 style={{ margin: 0, fontSize: 17, fontWeight: 700, letterSpacing: "-0.02em" }}>
                {status === "done" ? copy.doneTitle : copy.title}
              </h1>
              <p style={{ margin: 0, fontSize: 12, color: "#8B93A1", lineHeight: 1.5 }}>
                {status === "done" ? copy.doneSubtitle : copy.subtitle}
              </p>
            </div>

            {error && (
              <div
                style={{
                  padding: "9px 11px",
                  borderRadius: 11,
                  border: "1px solid rgba(255,118,107,0.45)",
                  background: "rgba(255,118,107,0.09)",
                  color: "#FF766B",
                  fontSize: 11.5,
                  textAlign: "left",
                  lineHeight: 1.4,
                }}
              >
                {error}
              </div>
            )}

            {revealedSecret && (
              <div
                style={{
                  display: "flex",
                  flexDirection: "column",
                  gap: 8,
                  padding: 10,
                  borderRadius: 11,
                  background: "#0A0B0D",
                  border: "1px solid #25282E",
                  textAlign: "left",
                }}
              >
                <div
                  className="cal-tabular"
                  style={{
                    fontSize: 10.5,
                    wordBreak: "break-all",
                    color: "#E5E8EE",
                    lineHeight: 1.45,
                  }}
                >
                  {revealedSecret}
                </div>
                <div style={{ display: "flex", gap: 6 }}>
                  <button
                    type="button"
                    className="cal-pill-btn cal-btn-primary"
                    style={{ flex: 1, height: 34, fontSize: 12 }}
                    onClick={() => void copySecret()}
                  >
                    {copied ? <Check size={13} /> : <Copy size={13} />}
                    {copied ? "Copied" : "Copy Secret"}
                  </button>
                  <button
                    type="button"
                    className="cal-pill-btn cal-btn-outline"
                    style={{ height: 34, padding: "0 14px", fontSize: 12 }}
                    onClick={() => window.close()}
                  >
                    Done
                  </button>
                </div>
              </div>
            )}

            {status === "ready" && pendingReq && (
              <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 2 }}>
                <button
                  type="button"
                  className="cal-pill-btn cal-btn-primary"
                  style={{ width: "100%", height: 42, fontSize: 13 }}
                  disabled={busy}
                  onClick={() => void runPasskey()}
                >
                  <Fingerprint size={16} />
                  {busy ? "Waiting for Passkey…" : copy.button}
                </button>
                <button
                  type="button"
                  className="cal-btn-ghost"
                  style={{ fontSize: 11.5, color: "#7C828D" }}
                  onClick={() => window.close()}
                >
                  Cancel
                </button>
              </div>
            )}

            {status === "error" && (
              <button
                type="button"
                className="cal-pill-btn cal-btn-outline"
                style={{ width: "100%", height: 38, fontSize: 12 }}
                onClick={() => window.close()}
              >
                Close
              </button>
            )}
          </>
        )}
      </div>
    </div>
  );
}

const rootEl = document.getElementById("root");
if (rootEl) {
  createRoot(rootEl).render(<PasskeyAuthApp />);
}
