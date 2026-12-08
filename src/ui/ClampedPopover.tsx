import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { animated, SPRING_SNAPPY, useMotionImmediate, useSpring } from "./motion";

const POPOVER_MARGIN = 10;

export interface ClampedPopoverProps {
  className?: string;
  style?: React.CSSProperties;
  role?: React.AriaRole;
  children: React.ReactNode;
}

/**
 * Dropdown popover that synchronously clamps its horizontal position before paint
 * so it never clips past the enclosing card or viewport edge at any width
 * (including Popup, Side Panel, Document PiP, and Shadow DOM overlays).
 */
export const ClampedPopover: React.FC<ClampedPopoverProps> = ({
  className,
  style,
  role,
  children,
}) => {
  const ref = useRef<HTMLDivElement | null>(null);
  const [shiftX, setShiftX] = useState(0);
  const immediate = useMotionImmediate();

  const enterSpring = useSpring({
    from: { opacity: 0, y: -5, scale: 0.96 },
    to: { opacity: 1, y: 0, scale: 1 },
    config: SPRING_SNAPPY,
    immediate,
  });

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ownerDoc = el.ownerDocument ?? document;
    const ownerWin = ownerDoc.defaultView ?? window;

    const clamp = () => {
      el.style.transform = "translateX(0px)";
      const rect = el.getBoundingClientRect();
      const vw = ownerDoc.documentElement.clientWidth || ownerWin.innerWidth;
      if (!vw || rect.width <= 0) {
        setShiftX(0);
        return;
      }

      let minLeft = POPOVER_MARGIN;
      let maxRight = vw - POPOVER_MARGIN;

      const card = el.closest(".cal-lg-card");
      if (card) {
        const cardRect = card.getBoundingClientRect();
        const cardMinLeft = Math.max(minLeft, cardRect.left + 6);
        const cardMaxRight = Math.min(maxRight, cardRect.right - 6);
        if (cardMaxRight - cardMinLeft >= rect.width) {
          minLeft = cardMinLeft;
          maxRight = cardMaxRight;
        }
      }

      let dx = 0;
      if (rect.right > maxRight) {
        dx -= rect.right - maxRight;
      }
      if (rect.left + dx < minLeft) {
        dx = minLeft - rect.left;
      }
      const rounded = Math.round(dx);
      el.style.transform = rounded !== 0 ? `translateX(${rounded}px)` : "";
      setShiftX(rounded);
    };

    clamp();
    ownerWin.addEventListener("resize", clamp);
    return () => ownerWin.removeEventListener("resize", clamp);
  }, []);

  return (
    <animated.div
      ref={ref}
      role={role}
      className={className}
      onClick={(e) => e.stopPropagation()}
      style={{
        ...style,
        maxWidth: `calc(100vw - ${POPOVER_MARGIN * 2}px)`,
        transformOrigin: "top left",
        opacity: enterSpring.opacity,
        transform: enterSpring.y.to(
          (y) => `translate3d(${shiftX}px, ${y}px, 0) scale(${enterSpring.scale.get()})`,
        ),
      }}
    >
      {children}
    </animated.div>
  );
};

/**
 * Dismisses an open popover on any outside pointerdown (Shadow DOM & Document PiP safe),
 * Escape key press, or window blur.
 */
export function useDismissOnOutside(
  open: boolean,
  containerRef: React.RefObject<HTMLElement | null>,
  onDismiss: () => void,
): void {
  const onDismissRef = useRef(onDismiss);
  onDismissRef.current = onDismiss;

  useEffect(() => {
    if (!open) return;
    const ownerDoc = containerRef.current?.ownerDocument ?? document;
    const ownerWin = ownerDoc.defaultView ?? window;

    const handlePointerDown = (e: PointerEvent) => {
      const wrap = containerRef.current;
      if (!wrap) {
        onDismissRef.current();
        return;
      }
      const path = typeof e.composedPath === "function" ? e.composedPath() : [];
      if (path.includes(wrap) || (e.target instanceof Node && wrap.contains(e.target))) {
        return;
      }
      onDismissRef.current();
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onDismissRef.current();
      }
    };

    const handleBlur = () => {
      onDismissRef.current();
    };

    ownerDoc.addEventListener("pointerdown", handlePointerDown, true);
    ownerWin.addEventListener("keydown", handleKeyDown, true);
    ownerWin.addEventListener("blur", handleBlur);
    return () => {
      ownerDoc.removeEventListener("pointerdown", handlePointerDown, true);
      ownerWin.removeEventListener("keydown", handleKeyDown, true);
      ownerWin.removeEventListener("blur", handleBlur);
    };
  }, [open, containerRef]);
}
