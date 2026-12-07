import React, { useEffect, useRef, useState } from "react";
import { ArrowRight, Loader2 } from "lucide-react";
import { rubberBand } from "../shared/intentTradeMath";

interface SlideToConfirmProps {
  label: string;
  tint: string;
  onTint: string;
  enabled?: boolean;
  working?: boolean;
  onConfirm: () => void;
}

const TRACK_HEIGHT = 50;
const INSET = 4;
const THUMB_SIZE = TRACK_HEIGHT - INSET * 2;
const RUBBER_BAND_LIMIT = 20;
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
 * Calovan's tactile Slide-to-Confirm pill track ported from `SlideToConfirm.kt`.
 * Supports pointer-captured horizontal drag with rubber-band resistance, velocity fling
 * confirmation, spring snap-back when released short, and Enter/Space keyboard accessibility.
 */
export const SlideToConfirm: React.FC<SlideToConfirmProps> = ({
  label,
  tint,
  onTint,
  enabled = true,
  working = false,
  onConfirm,
}) => {
  const trackRef = useRef<HTMLDivElement | null>(null);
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
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => measureTravel());
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Snap back to rest once work completes or control disables
  useEffect(() => {
    if (!working && confirmed) {
      setConfirmed(false);
      setOffsetPx(0);
    }
  }, [working, confirmed]);

  useEffect(() => {
    if (!enabled && !working && offsetPx !== 0) {
      setOffsetPx(0);
    }
  }, [enabled, working, offsetPx]);

  const progress = Math.max(0, Math.min(1, offsetPx / Math.max(1, travelPx)));
  const labelAlpha = Math.max(0, Math.min(1, 1 - progress * 1.4));
  const fillWidth = Math.max(THUMB_SIZE + INSET * 2, THUMB_SIZE + INSET * 2 + offsetPx);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!enabled || working || e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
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
    setOffsetPx(clamped);
  };

  const finishDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragging) return;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    setDragging(false);

    const flung = velocityRef.current >= FLING_VELOCITY_PX_PER_SEC;
    if (offsetPx >= travelPx * 0.88 || (flung && offsetPx >= travelPx * 0.58)) {
      setConfirmed(true);
      setOffsetPx(travelPx);
      onConfirm();
    } else {
      setOffsetPx(0);
    }
  };

  return (
    <div
      ref={trackRef}
      role="button"
      tabIndex={enabled && !working ? 0 : -1}
      aria-label={label}
      aria-disabled={!enabled || working}
      onKeyDown={(e) => {
        if (!enabled || working) return;
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          setConfirmed(true);
          setOffsetPx(travelPx);
          onConfirm();
        }
      }}
      style={{
        position: "relative",
        width: "100%",
        height: TRACK_HEIGHT,
        borderRadius: 999,
        background: hexToRgba(tint, enabled ? 0.16 : 0.07),
        overflow: "hidden",
        userSelect: "none",
        touchAction: "none",
        cursor: enabled && !working ? "grab" : "not-allowed",
        outline: "none",
      }}
    >
      {/* Poured track fill trailing the thumb */}
      <div
        style={{
          position: "absolute",
          left: 0,
          top: 0,
          bottom: 0,
          width: fillWidth,
          borderRadius: 999,
          background: hexToRgba(tint, enabled ? 0.22 : 0),
          transition: dragging ? "none" : "width 240ms cubic-bezier(0.22, 1, 0.36, 1)",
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
          color: enabled ? tint : "#5A5D58",
          fontSize: 13,
          fontWeight: 700,
          letterSpacing: "0.01em",
          opacity: working ? 0 : labelAlpha,
          transition: dragging ? "none" : "opacity 180ms ease",
        }}
      >
        {label}
      </div>

      {/* Draggable circular thumb */}
      <div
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
          background: enabled ? tint : "#1E1E1E",
          color: enabled ? onTint : "#666666",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          transform: `translate3d(${offsetPx}px, 0, 0) scale(${dragging ? 1.06 : 1})`,
          transition: dragging
            ? "none"
            : "transform 240ms cubic-bezier(0.22, 1, 0.36, 1), background 160ms ease",
          cursor: enabled && !working ? (dragging ? "grabbing" : "grab") : "not-allowed",
          boxShadow: enabled ? "0 2px 10px rgba(0,0,0,0.45)" : "none",
        }}
      >
        {working ? (
          <Loader2
            size={18}
            style={{ animation: "calovan-spin 0.9s linear infinite" }}
          />
        ) : (
          <ArrowRight size={18} strokeWidth={2.4} />
        )}
      </div>

      <style>{`@keyframes calovan-spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }`}</style>
    </div>
  );
};
