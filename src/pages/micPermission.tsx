import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { Mic, CheckCircle2, AlertCircle } from "lucide-react";
import type { BackgroundResponse } from "../shared/extensionMessages";
import "../styles/calovan.css";

function MicPermissionApp() {
  const [status, setStatus] = useState<"idle" | "enabling" | "granted" | "denied">("idle");
  const [error, setError] = useState<string | null>(null);
  const [permState, setPermState] = useState<PermissionState | null>(null);

  useEffect(() => {
    let active = true;
    if (!navigator.permissions?.query) return;
    void navigator.permissions
      .query({ name: "microphone" as PermissionName })
      .then((perm) => {
        if (!active) return;
        setPermState(perm.state);
        if (perm.state === "denied") {
          setStatus("denied");
          setError(
            "Chrome has blocked microphone access for Calovan. Click the site settings icon in Chrome's address bar and change Microphone to Allow, then try again.",
          );
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  const requestMic = async () => {
    if (status === "enabling" || status === "granted") return;
    setError(null);
    setStatus("enabling");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      for (const track of stream.getTracks()) track.stop();
      const res = (await chrome.runtime.sendMessage({
        type: "MIC_PERMISSION_GRANTED",
      })) as BackgroundResponse | undefined;
      if (res && res.ok && res.state?.room && res.state.voice.micMuted && res.state.voice.error) {
        setStatus("denied");
        setError(res.state.voice.error);
        return;
      }
      setStatus("granted");
      setTimeout(() => window.close(), 900);
    } catch (err) {
      setStatus("denied");
      const domName = err instanceof DOMException ? err.name : "";
      if (domName === "NotFoundError" || domName === "DevicesNotFoundError") {
        setError("No microphone was detected. Connect a microphone and try again.");
      } else if (domName === "NotAllowedError" || domName === "PermissionDeniedError") {
        setError(
          'Microphone permission was not granted. Click "Allow microphone" and choose "Allow while visiting" in Chrome\'s prompt.',
        );
      } else {
        setError(
          err instanceof Error
            ? err.message
            : "Microphone access was blocked. Allow microphone permission in Chrome site settings.",
        );
      }
    }
  };

  return (
    <div
      style={{
        minHeight: "100vh",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: 24,
        background: "#000000",
        color: "#F5F5F5",
      }}
    >
      <div
        className="cal-card"
        style={{
          width: "100%",
          maxWidth: 420,
          padding: 28,
          display: "flex",
          flexDirection: "column",
          gap: 16,
          textAlign: "center",
        }}
      >
        <div
          style={{
            width: 52,
            height: 52,
            borderRadius: 999,
            margin: "0 auto",
            background: status === "granted" ? "#C4F564" : "#232323",
            color: status === "granted" ? "#0A0A0A" : "#C4F564",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          {status === "granted" ? (
            <CheckCircle2 size={24} />
          ) : status === "denied" ? (
            <AlertCircle size={24} color="#FF766B" />
          ) : (
            <Mic size={24} />
          )}
        </div>

        <h1 style={{ margin: 0, fontSize: 20, fontWeight: 600 }}>
          {status === "granted" ? "Microphone ready" : "Enable room microphone"}
        </h1>

        <p style={{ margin: 0, fontSize: 13, color: "#A3A3A3", lineHeight: 1.5 }}>
          {status === "granted"
            ? "Voice is active in your Calovan room. Returning you to Phoenix…"
            : 'Choose "Allow while visiting" in Chrome\'s prompt so Calovan voice stays live after this tab closes.'}
        </p>

        {status !== "granted" && permState !== "denied" && (
          <div
            style={{
              padding: "9px 12px",
              borderRadius: 12,
              border: "1px solid rgba(245, 185, 66, 0.34)",
              background: "rgba(245, 185, 66, 0.08)",
              color: "#F5D27A",
              fontSize: 12,
              lineHeight: 1.45,
              textAlign: "left",
            }}
          >
            Avoid <strong>&ldquo;Allow this time&rdquo;</strong> — Chrome turns off temporary
            microphone access as soon as this setup tab closes.
          </div>
        )}

        {error && (
          <div
            style={{
              padding: "10px 12px",
              borderRadius: 12,
              border: "1px solid #FF766B",
              color: "#FF766B",
              fontSize: 12,
              lineHeight: 1.45,
              textAlign: "left",
            }}
          >
            {error}
          </div>
        )}

        {status !== "granted" && (
          <button
            type="button"
            className="cal-pill-btn cal-btn-primary"
            disabled={status === "enabling"}
            style={{ width: "100%", height: 44, opacity: status === "enabling" ? 0.7 : 1 }}
            onClick={() => void requestMic()}
          >
            <Mic size={16} />
            {status === "enabling" ? "Enabling microphone…" : "Allow microphone"}
          </button>
        )}
      </div>
    </div>
  );
}

const rootEl = document.getElementById("root");
if (rootEl) {
  createRoot(rootEl).render(<MicPermissionApp />);
}
