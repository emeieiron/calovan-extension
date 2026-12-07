import React, { useEffect, useRef, useState } from "react";
import { ArrowRight, Loader2 } from "lucide-react";
import { rubberBand } from "../shared/intentTradeMath";
import { createSpring, type SpringController } from "./liquidGlass/engine";

interface SlideToConfirmProps {
  label: string;
  tint: string;
  onTint: string;
  enabled?: boolean;
  working?: boolean;
  onConfirm: () => void;
  onDisabledAttempt?: () => void;
}

const TRACK_HEIGHT = 48;
const INSET = 4;
const THUMB_SIZE = TRACK_HEIGHT - INSET * 2;
const RUBBER_BAND_LIMIT = 18;
const FLING_VELOCITY_PX_PER_SEC = 420;

function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.replace("#", "");
  if (clean.length !== 6) return `rgba(196, 245, 100, ${alpha})`;
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

/**
 * Calovan's tactile Liquid Glass Slide-to-Confirm track powered by `liquidglass.dev` spring physics.
 */
export const SlideToConfirm: React.FC<SlideToConfirmProps> = ({
  label,
  tint,
  onTint,
  enabled = true,
  working = false,
  onConfirm,
  onDisabledAttempt,
}) => {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const springRef = useRef<SpringController | null>(null);
  const [offsetPx, setOffsetPx] = useState(0);
  const [travelPx, setTravelPx] = useState(220);
  const [dragging, setDragging] = useState(false);
  const [confirmed, setConfirmed] = useState(false);

  const dragStartXRef = useRef(0);
  const dragStartOffsetRef = useRef(0);
  const lastSampleRef = useRef<{ x: number; t: number }>({ x: 0, t: 0 });
  const velocityRef = useRef(0);

  const measureTravel = () => {
    const w = trackRef.current?.clientWidth ?? 300;
    const t = Math.max(1, w - THUMB_SIZE - INSET * 2);
    setTravelPx(t);
    return t;
  };

  useEffect(() => {
    measureTravel();
    const el = trackRef.current;
    const hostWin = el?.ownerDocument?.defaultView ?? window;
    springRef.current = createSpring(
      0,
      (val) => setOffsetPx(val),
      { stiffness: 460, damping: 32, hostWindow: hostWin },
    );

    if (!el || typeof ResizeObserver === "undefined") {
      return () => {
        springRef.current?.stop();
      };
    }
    const ro = new ResizeObserver(() => measureTravel());
    ro.observe(el);
    return () => {
      ro.disconnect();
      springRef.current?.stop();
    };
  }, []);

  useEffect(() => {
    if (!working && confirmed) {
      setConfirmed(false);
      springRef.current?.set(0);
    }
  }, [working, confirmed]);

  useEffect(() => {
    if (!enabled && !working && offsetPx !== 0) {
      springRef.current?.set(0);
    }
  }, [enabled, working, offsetPx]);

  const progress = Math.max(0, Math.min(1, offsetPx / Math.max(1, travelPx)));
  const labelAlpha = Math.max(0, Math.min(1, 1 - progress * 1.4));
  const fillWidth = Math.max(THUMB_SIZE + INSET * 2, THUMB_SIZE + INSET * 2 + offsetPx);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    if (!enabled) {
      if (!working) onDisabledAttempt?.();
      return;
    }
    if (working) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    springRef.current?.stop();
    measureTravel();
    dragStartXRef.current = e.clientX;
    dragStartOffsetRef.current = offsetPx;
    lastSampleRef.current = { x: e.clientX, t: performance.now() };
    velocityRef.current = 0;
    setDragging(true);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragging || !enabled || working) return;
    const now = performance.now();
    const dt = Math.max(1, now - lastSampleRef.current.t);
    velocityRef.current = ((e.clientX - lastSampleRef.current.x) / dt) * 1000;
    lastSampleRef.current = { x: e.clientX, t: now };

    const raw = Math.max(0, dragStartOffsetRef.current + (e.clientX - dragStartXRef.current));
    const clamped =
      raw <= travelPx ? raw : travelPx + rubberBand(raw - travelPx, RUBBER_BAND_LIMIT);
    springRef.current?.set(clamped, { immediate: true });
  };

  const finishDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragging) return;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    setDragging(false);

    const flung = velocityRef.current >= FLING_VELOCITY_PX_PER_SEC;
    if (offsetPx >= travelPx * 0.86 || (flung && offsetPx >= travelPx * 0.56)) {
      setConfirmed(true);
      springRef.current?.set(travelPx);
      onConfirm();
    } else {
      springRef.current?.set(0);
    }
  };

  return (
    <div
      ref={trackRef}
      role="button"
      className="cal-slide-track"
      tabIndex={enabled && !working ? 0 : -1}
      aria-label={label}
      aria-disabled={!enabled || working}
      onPointerDown={(e) => {
        if (!enabled && !working && e.button === 0) {
          onDisabledAttempt?.();
        }
      }}
      onKeyDown={(e) => {
        if (working) return;
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          if (!enabled) {
            onDisabledAttempt?.();
            return;
          }
          setConfirmed(true);
          springRef.current?.set(travelPx);
          onConfirm();
        }
      }}
      style={{
        position: "relative",
        width: "100%",
        height: TRACK_HEIGHT,
        borderRadius: 999,
        background:
          "linear-gradient(180deg, rgba(255, 255, 255, 0.065) 0%, rgba(8, 12, 17, 0.62) 100%)",
        border: `1px solid ${hexToRgba(tint, enabled ? 0.34 : 0.14)}`,
        boxShadow:
          "inset 0 2px 8px rgba(0, 0, 0, 0.48), inset 0 1px 0 rgba(255, 255, 255, 0.14)",
        overflow: "hidden",
        userSelect: "none",
        touchAction: "none",
        cursor: enabled && !working ? "grab" : "not-allowed",
        opacity: enabled || working ? 1 : 0.62,
        outline: "none",
      }}
    >
      {/* Liquid fill trailing the thumb */}
      <div
        style={{
          position: "absolute",
          left: 0,
          top: 0,
          bottom: 0,
          width: fillWidth,
          borderRadius: 999,
          background: hexToRgba(tint, enabled ? 0.19 : 0),
          pointerEvents: "none",
        }}
      />

      {/* Centered action label */}
      <div
        style={{
          position: "absolute",
          inset: 0,
          paddingLeft: THUMB_SIZE,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          pointerEvents: "none",
          color: enabled ? "#ECF8D5" : "#646B76",
          fontSize: 13,
          fontWeight: 700,
          letterSpacing: "-0.01em",
          opacity: working ? 0 : labelAlpha,
          transition: dragging ? "none" : "opacity 160ms ease",
        }}
      >
        {label}
      </div>

      {/* Glowing Liquid Glass circular thumb (flattens cleanly in PiP OLED theme) */}
      <div
        className="cal-slide-thumb"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={finishDrag}
        onPointerCancel={finishDrag}
        style={{
          position: "absolute",
          top: INSET,
          left: INSET,
          width: THUMB_SIZE,
          height: THUMB_SIZE,
          borderRadius: 999,
          background: enabled
            ? `linear-gradient(180deg, #ffffff38 0%, transparent 45%), ${tint}`
            : "rgba(255, 255, 255, 0.08)",
          color: enabled ? onTint : "#666E7A",
          border: enabled ? "1px solid rgba(255, 255, 255, 0.45)" : "1px solid transparent",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          transform: `translate3d(${offsetPx}px, 0, 0) scale(${dragging ? 1.07 : 1})`,
          transition: dragging ? "none" : "background 160ms ease",
          cursor: enabled && !working ? (dragging ? "grabbing" : "grab") : "not-allowed",
          boxShadow: enabled
            ? `inset 0 1px 0 rgba(255, 255, 255, 0.65), 0 0 20px ${hexToRgba(tint, 0.48)}`
            : "none",
        }}
      >
        {working ? (
          <Loader2
            size={18}
            style={{ animation: "calovan-spin 0.9s linear infinite" }}
          />
        ) : (
          <ArrowRight size={17} strokeWidth={2.5} />
        )}
      </div>

      <style>{`@keyframes calovan-spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }`}</style>
    </div>
  );
};
