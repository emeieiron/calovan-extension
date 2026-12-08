import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createGlass, createSpring, type GlassController, type SpringController } from "./engine";

function prefersReducedTransparency(): boolean {
  if (typeof matchMedia !== "function") return false;
  return matchMedia("(prefers-reduced-transparency: reduce)").matches;
}

export interface GlassSurfaceProps extends React.HTMLAttributes<HTMLDivElement> {
  radius?: number;
  refraction?: number;
  bezel?: number;
  curvature?: number;
  blur?: number;
  specular?: number;
  specularWidth?: number;
  lightAngle?: number;
  tone?: "obsidian" | "lime" | "cyan" | "coral";
  /** Disable SVG optical displacement (e.g. for ultra-nested inner chips) while keeping specular CSS glass. */
  optics?: boolean;
}

/**
 * Dark Liquid Glass container backed by liquidglass.dev's `createGlass({ mode: 'backdrop', fit: true })`
 * SVG displacement refraction in Chromium, paired with a crisp directional specular rim and
 * pointer-events-free optical backing layer so text and controls stay razor sharp.
 */
export const GlassSurface = React.forwardRef<HTMLDivElement, GlassSurfaceProps>(
  function GlassSurface(
    {
      radius = 20,
      refraction = 18,
      bezel = 0.34,
      curvature = 4,
      blur = 6,
      specular = 0.48,
      specularWidth = 1.6,
      lightAngle = -125,
      tone = "obsidian",
      optics = true,
      className = "",
      style,
      children,
      ...rest
    },
    forwardedRef,
  ) {
    const backdropRef = useRef<HTMLSpanElement | null>(null);

    useEffect(() => {
      const el = backdropRef.current;
      if (!el || !optics || prefersReducedTransparency()) return;
      let ctrl: GlassController | null = null;
      try {
        ctrl = createGlass(el, {
          mode: "backdrop",
          fit: true,
          clip: true,
          radius,
          refraction,
          bezel,
          curvature,
          chroma: 0,
          blur,
          specular,
          specularWidth,
          lightAngle,
          fallback: "blur(24px) saturate(1.7)",
        });
      } catch {
        // Gracefully degrade to CSS glass layer in headless/jsdom test environments
      }
      return () => {
        ctrl?.destroy();
      };
    }, [optics, radius, refraction, bezel, curvature, blur, specular, specularWidth, lightAngle]);

    const toneClass =
      tone === "lime"
        ? "cal-lg-surface--lime"
        : tone === "cyan"
          ? "cal-lg-surface--cyan"
          : tone === "coral"
            ? "cal-lg-surface--coral"
            : "";

    return (
      <div
        ref={forwardedRef}
        className={`cal-lg-surface ${toneClass} ${className}`.trim()}
        style={{
          borderRadius: radius,
          ...style,
        }}
        {...rest}
      >
        <span
          ref={backdropRef}
          aria-hidden="true"
          className="cal-lg-surface__lens"
          style={{ borderRadius: radius }}
        />
        <span
          aria-hidden="true"
          className="cal-lg-surface__tint"
          style={{ borderRadius: radius }}
        />
        <div className="cal-lg-surface__body">{children}</div>
      </div>
    );
  },
);

export interface GlassSegmentedOption<T extends string> {
  value: T;
  label: React.ReactNode;
  accent?: "lime" | "cyan" | "neutral";
}

interface GlassSegmentedProps<T extends string> {
  options: ReadonlyArray<GlassSegmentedOption<T>>;
  value: T;
  onChange: (next: T) => void;
  ariaLabel?: string;
  variant?: "glass" | "flat";
  fullWidth?: boolean;
}

/**
 * Spring-animated segmented control powered by `liquidglass.dev`'s `createSpring`.
 * Supports both Liquid Glass (for overlays/popup) and flat OLED Calovan tabs (for always-on PiP).
 */
export function GlassSegmented<T extends string>({
  options,
  value,
  onChange,
  ariaLabel = "View switcher",
  variant = "glass",
  fullWidth = false,
}: GlassSegmentedProps<T>) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const btnRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const thumbRef = useRef<HTMLSpanElement | null>(null);
  const springRef = useRef<SpringController | null>(null);
  const posRef = useRef({ x: 0, w: 68, initialized: false });

  const activeIndex = Math.max(
    0,
    options.findIndex((o) => o.value === value),
  );
  const activeOption = options[activeIndex];
  const activeAccent = activeOption?.accent ?? "neutral";

  const applyThumbGeometry = (x: number, velocity: number) => {
    const thumb = thumbRef.current;
    const buttons = btnRefs.current;
    if (!thumb || buttons.length === 0) return;

    const first = buttons[0];
    if (!first) return;
    const lefts = buttons.map((b) => b?.offsetLeft ?? 0);
    const widths = buttons.map((b) => b?.offsetWidth ?? 64);

    let w = widths[0];
    if (lefts.length >= 2) {
      let i = 0;
      while (i < lefts.length - 2 && x > lefts[i + 1]) i++;
      const span = Math.max(1, lefts[i + 1] - lefts[i]);
      const f = Math.max(0, Math.min(1, (x - lefts[i]) / span));
      w = widths[i] + (widths[i + 1] - widths[i]) * f;
    }

    const stretch = variant === "flat" ? 0 : Math.min(11, Math.abs(velocity) * 0.018);
    const drawW = Math.max(24, w + stretch);
    const drawH = Math.max(22, first.offsetHeight - stretch * 0.16);
    const drawX = x - stretch / 2;
    const drawY = first.offsetTop + (first.offsetHeight - drawH) / 2;

    thumb.style.width = `${drawW}px`;
    thumb.style.height = `${drawH}px`;
    thumb.style.transform = `translate3d(${drawX}px, ${drawY}px, 0)`;
    thumb.style.opacity = "1";
  };

  useLayoutEffect(() => {
    const hostWin = containerRef.current?.ownerDocument?.defaultView ?? window;
    const targetBtn = btnRefs.current[activeIndex];
    if (!targetBtn) return;

    if (!springRef.current) {
      posRef.current.x = targetBtn.offsetLeft;
      springRef.current = createSpring(
        targetBtn.offsetLeft,
        (val, vel) => {
          posRef.current.x = val;
          applyThumbGeometry(val, vel);
        },
        { stiffness: 420, damping: 30, hostWindow: hostWin },
      );
      applyThumbGeometry(targetBtn.offsetLeft, 0);
      posRef.current.initialized = true;
    } else {
      springRef.current.set(targetBtn.offsetLeft, {
        immediate: !posRef.current.initialized,
      });
    }
  }, [activeIndex, options.length]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => {
      const btn = btnRefs.current[activeIndex];
      if (!btn || !springRef.current) return;
      springRef.current.set(btn.offsetLeft, { immediate: true });
      applyThumbGeometry(btn.offsetLeft, 0);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [activeIndex]);

  useEffect(() => {
    return () => {
      springRef.current?.stop();
      springRef.current = null;
    };
  }, []);

  return (
    <div
      ref={containerRef}
      role="tablist"
      aria-label={ariaLabel}
      className={`cal-lg-seg ${variant === "flat" ? "cal-lg-seg--flat" : ""} ${
        fullWidth ? "cal-lg-seg--full" : ""
      }`.trim()}
    >
      <span
        ref={thumbRef}
        aria-hidden="true"
        className={`cal-lg-seg__thumb ${
          activeAccent === "lime"
            ? "cal-lg-seg__thumb--lime"
            : activeAccent === "cyan"
              ? "cal-lg-seg__thumb--cyan"
              : ""
        }`}
        style={{ opacity: 0 }}
      />
      {options.map((opt, idx) => {
        const selected = idx === activeIndex;
        return (
          <button
            key={opt.value}
            ref={(node) => {
              btnRefs.current[idx] = node;
            }}
            type="button"
            role="tab"
            aria-selected={selected}
            className={`cal-lg-seg__btn ${selected ? "is-active" : ""} ${
              selected && opt.accent === "lime"
                ? "is-lime"
                : selected && opt.accent === "cyan"
                  ? "is-cyan"
                  : ""
            }`}
            onClick={() => onChange(opt.value)}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}

interface GlassSwitchProps {
  label: string;
  description?: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (next: boolean) => void;
}

/**
 * Tactile Liquid Glass switch powered by `liquidglass.dev`'s `createSpring` with press-squish physics.
 */
export const GlassSwitch: React.FC<GlassSwitchProps> = ({
  label,
  description,
  checked,
  disabled = false,
  onChange,
}) => {
  const controlRef = useRef<HTMLButtonElement | null>(null);
  const thumbRef = useRef<HTMLSpanElement | null>(null);
  const xSpringRef = useRef<SpringController | null>(null);
  const pSpringRef = useRef<SpringController | null>(null);
  const stateRef = useRef({ x: checked ? 1 : 0, v: 0, p: 0 });
  const [pressed, setPressed] = useState(false);

  const renderThumb = () => {
    const thumb = thumbRef.current;
    if (!thumb) return;
    const { x, v, p } = stateRef.current;
    // .cal-lg-switch is 40x22 border-box with 1px border -> 38x20 inner content box.
    // 16px thumb with 2px inner inset is concentric with the 10px inner end-cap arcs (3px outer gap on all sides).
    const innerW = 38;
    const innerH = 20;
    const inset = 2;
    const baseSize = innerH - inset * 2;
    const stretch = Math.min(5, Math.abs(v) * 0.9);
    const w = baseSize + 5 * p + stretch;
    const h = Math.max(12, Math.min(innerH - 2, baseSize + 2 * p - stretch * 0.12));
    const travel = innerW - innerH;
    const center = innerH / 2 + travel * x;
    const left = Math.max(inset, Math.min(innerW - w - inset, center - w / 2));
    const top = (innerH - h) / 2;
    thumb.style.width = `${w}px`;
    thumb.style.height = `${h}px`;
    thumb.style.transform = `translate3d(${left}px, ${top}px, 0)`;
  };

  useEffect(() => {
    const hostWin = controlRef.current?.ownerDocument?.defaultView ?? window;
    const xSpring = createSpring(
      checked ? 1 : 0,
      (val, vel) => {
        stateRef.current.x = val;
        stateRef.current.v = vel;
        renderThumb();
      },
      { stiffness: 440, damping: 28, hostWindow: hostWin },
    );
    const pSpring = createSpring(
      0,
      (val) => {
        stateRef.current.p = val;
        renderThumb();
      },
      { stiffness: 600, damping: 36, hostWindow: hostWin },
    );
    xSpringRef.current = xSpring;
    pSpringRef.current = pSpring;
    renderThumb();
    return () => {
      xSpring.stop();
      pSpring.stop();
    };
  }, []);

  useEffect(() => {
    xSpringRef.current?.set(checked ? 1 : 0);
  }, [checked]);

  useEffect(() => {
    pSpringRef.current?.set(pressed ? 1 : 0);
  }, [pressed]);

  return (
    <div className="cal-lg-switch-row">
      <div style={{ minWidth: 0 }}>
        <div style={{ fontSize: 13, fontWeight: 500, color: "#F2F5F9" }}>{label}</div>
        {description && (
          <div style={{ fontSize: 11, color: "#8B93A1", marginTop: 1 }}>{description}</div>
        )}
      </div>
      <button
        ref={controlRef}
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        disabled={disabled}
        className={`cal-lg-switch ${checked ? "is-checked" : ""}`}
        onPointerDown={() => !disabled && setPressed(true)}
        onPointerUp={() => setPressed(false)}
        onPointerCancel={() => setPressed(false)}
        onPointerLeave={() => setPressed(false)}
        onClick={() => !disabled && onChange(!checked)}
      >
        <span ref={thumbRef} className="cal-lg-switch__thumb" />
      </button>
    </div>
  );
};
