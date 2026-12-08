import React, {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  animated,
  Globals,
  to,
  useSpring,
  useSprings,
  useTransition,
  type SpringConfig,
} from "@react-spring/web";

/**
 * Calovan motion presets — tuned for fast, near-critically-damped responsiveness
 * (120–190ms settle, interruptible, zero sluggish bounce during live trading).
 */
export const SPRING_SNAPPY: SpringConfig = { tension: 520, friction: 36 };
export const SPRING_SHEET: SpringConfig = { tension: 420, friction: 34 };
export const SPRING_COLLAPSE: SpringConfig = { tension: 440, friction: 34, clamp: true };
export const SPRING_POP: SpringConfig = { tension: 480, friction: 26 };
export const SPRING_NUMBER: SpringConfig = { tension: 320, friction: 28, precision: 0.005 };

// Respect OS reduced-motion preference globally across all react-spring animations
if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
  const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
  Globals.assign({ skipAnimation: mq.matches });
  const onChange = (e: MediaQueryListEvent) => {
    Globals.assign({ skipAnimation: e.matches });
  };
  if (typeof mq.addEventListener === "function") {
    mq.addEventListener("change", onChange);
  }
}

const MotionImmediateContext = createContext<boolean>(false);

/**
 * Wraps a surface tree so Document Picture-in-Picture windows (whose host tab's rAF
 * may be throttled when backgrounded) can bypass react-spring rAF ticks cleanly.
 */
export const MotionSurfaceProvider: React.FC<{
  immediate?: boolean;
  children: React.ReactNode;
}> = ({ immediate = false, children }) => (
  <MotionImmediateContext.Provider value={immediate}>{children}</MotionImmediateContext.Provider>
);

export function useMotionImmediate(): boolean {
  return useContext(MotionImmediateContext);
}

interface SpringCollapseProps {
  open: boolean;
  children: React.ReactNode;
  style?: React.CSSProperties;
}

/**
 * Smooth spring height + opacity reveal for collapsible drawers (`Top Up`, `Withdraw`,
 * `Import key`, `Export Key`, `Paste address`, Room roster) without clipping dynamic errors.
 */
export const SpringCollapse: React.FC<SpringCollapseProps> = ({ open, children, style }) => {
  const immediate = useMotionImmediate();
  const innerRef = useRef<HTMLDivElement | null>(null);
  const [measuredHeight, setMeasuredHeight] = useState(0);
  const [settledOpen, setSettledOpen] = useState(open);

  const transition = useTransition(open, {
    from: { height: 0, opacity: 0, y: -4 },
    enter: { height: measuredHeight || 1, opacity: 1, y: 0 },
    update: open ? { height: measuredHeight, opacity: 1, y: 0 } : undefined,
    leave: { height: 0, opacity: 0, y: -4 },
    config: SPRING_COLLAPSE,
    immediate,
    onStart: () => {
      if (!open) setSettledOpen(false);
    },
    onRest: () => {
      if (open) setSettledOpen(true);
    },
  });

  useLayoutEffect(() => {
    if (!open) return;
    const node = innerRef.current;
    if (!node) return;
    const updateHeight = () => {
      const next = Math.ceil(node.scrollHeight);
      if (next > 0) setMeasuredHeight(next);
    };
    updateHeight();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(updateHeight);
    ro.observe(node);
    return () => ro.disconnect();
  }, [open, children]);

  return transition((anim, isOpen) =>
    isOpen ? (
      <animated.div
        style={{
          overflow: settledOpen && open ? "visible" : "hidden",
          height: settledOpen && open ? "auto" : anim.height,
          opacity: anim.opacity,
          ...style,
        }}
      >
        <animated.div
          ref={innerRef}
          style={{
            transform: anim.y.to((y) => `translate3d(0, ${y}px, 0)`),
          }}
        >
          {children}
        </animated.div>
      </animated.div>
    ) : null,
  );
};

interface AnimatedNumberProps {
  value: number;
  format: (n: number) => string;
  className?: string;
  style?: React.CSSProperties;
}

/**
 * Rolls numeric trading readouts (notional, payout, size, odds) smoothly via spring physics
 * outside React re-renders. Snaps immediately when jumping from 0/invalid or in PiP mode.
 */
export const AnimatedNumber: React.FC<AnimatedNumberProps> = ({
  value,
  format,
  className,
  style,
}) => {
  const immediate = useMotionImmediate();
  const safeVal = Number.isFinite(value) ? value : 0;
  const prevRef = useRef<number | null>(null);
  const snapNow = immediate || prevRef.current === null || prevRef.current <= 0 || safeVal <= 0;

  useEffect(() => {
    prevRef.current = safeVal;
  }, [safeVal]);

  const spring = useSpring({
    n: safeVal,
    immediate: snapNow,
    config: SPRING_NUMBER,
  });

  return (
    <animated.span className={className} style={style}>
      {spring.n.to((n) => format(n))}
    </animated.span>
  );
};

interface SpringReceiptCardProps {
  status: "pending" | "success" | "failed";
  icon: React.ReactNode;
  children: React.ReactNode;
}

/**
 * Spring-animated execution receipt wrapper shared by Perps & Predict tickets.
 * Gently scales in on mount and pops the status icon when Solana settles.
 */
export const SpringReceiptCard: React.FC<SpringReceiptCardProps> = ({ status, icon, children }) => {
  const immediate = useMotionImmediate();
  const [cardSpring] = useSpring(
    () => ({
      from: { opacity: 0, y: 8, scale: 0.96 },
      to: { opacity: 1, y: 0, scale: 1 },
      config: SPRING_SHEET,
      immediate,
    }),
    [],
  );

  const [iconSpring] = useSpring(
    () => ({
      from: status === "pending" ? { scale: 0.85, opacity: 0.7 } : { scale: 0.6, opacity: 0 },
      to: { scale: 1, opacity: 1 },
      reset: status !== "pending",
      config: SPRING_POP,
      immediate,
    }),
    [status],
  );

  return (
    <animated.div
      className="cal-lg-card"
      style={{
        padding: "22px 16px 16px",
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        textAlign: "center",
        gap: 10,
        opacity: cardSpring.opacity,
        transform: to(
          [cardSpring.y, cardSpring.scale],
          (y, s) => `translate3d(0, ${y}px, 0) scale(${s})`,
        ),
      }}
    >
      <animated.div
        style={{
          display: "inline-flex",
          opacity: iconSpring.opacity,
          transform: iconSpring.scale.to((s) => `scale(${s})`),
        }}
      >
        {icon}
      </animated.div>
      {children}
    </animated.div>
  );
};

/**
 * Spring-interpolated dual-tone probability split bar for Predict 5m and Event markets.
 */
export const SpringOddsBar: React.FC<{ pct: number }> = ({ pct }) => {
  const immediate = useMotionImmediate();
  const clamped = Math.max(0, Math.min(100, Number.isFinite(pct) ? pct : 50));
  const spring = useSpring({
    width: clamped,
    config: SPRING_SHEET,
    immediate,
  });

  return (
    <div
      style={{
        height: 5,
        borderRadius: 999,
        overflow: "hidden",
        background: "rgba(255,255,255,0.08)",
        display: "flex",
        gap: 2,
      }}
    >
      <animated.div
        style={{
          width: spring.width.to((w) => `${w.toFixed(2)}%`),
          background: "linear-gradient(90deg, #9EE84B, #C4F564)",
          borderRadius: "999px 0 0 999px",
        }}
      />
      <div
        style={{
          flex: 1,
          background: "linear-gradient(90deg, #FF766B, #F05252)",
          borderRadius: "0 999px 999px 0",
        }}
      />
    </div>
  );
};

export { animated, to, useSpring, useSprings, useTransition };
