import { useState } from "react";
import { createRoot } from "react-dom/client";
import { Mic, CheckCircle2, AlertCircle } from "lucide-react";
import "../styles/calovan.css";

function MicPermissionApp() {
  const [status, setStatus] = useState<"idle" | "granted" | "denied">("idle");
  const [error, setError] = useState<string | null>(null);

  const requestMic = async () => {
    setError(null);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      for (const track of stream.getTracks()) track.stop();
      setStatus("granted");
      await chrome.runtime.sendMessage({ type: "MIC_PERMISSION_GRANTED" });
      setTimeout(() => window.close(), 900);
    } catch (err) {
      setStatus("denied");
      setError(
        err instanceof Error
          ? err.message
          : "Microphone access was blocked. Allow microphone permission in Chrome site settings.",
      );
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
            : "Chrome requires a one-time microphone grant so Calovan voice stays live while you switch markets on phoenix.trade."}
        </p>

        {error && (
          <div
            style={{
              padding: "10px 12px",
              borderRadius: 12,
              border: "1px solid #FF766B",
              color: "#FF766B",
              fontSize: 12,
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
            style={{ width: "100%", height: 44 }}
            onClick={requestMic}
          >
            <Mic size={16} />
            Allow microphone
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
