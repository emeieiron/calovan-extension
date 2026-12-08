import React from "react";

interface GoLiveIconProps {
  size?: number;
}

/**
 * Animated Crimson Core + Outward Broadcast Wave icon for Go live primary CTAs.
 * Uses GPU-composited SVG keyframes defined in `calovan.css` (paused under prefers-reduced-motion).
 */
export const GoLiveIcon: React.FC<GoLiveIconProps> = ({ size = 14 }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2.2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
    style={{ flexShrink: 0, display: "block" }}
  >
    <path className="cal-golive-outer" d="M4.9 19.1C1 15.2 1 8.8 4.9 4.9" />
    <path className="cal-golive-inner" d="M7.8 16.2c-2.3-2.3-2.3-6.1 0-8.5" />
    <path className="cal-golive-inner" d="M16.2 7.8c2.3 2.3 2.3 6.1 0 8.5" />
    <path className="cal-golive-outer" d="M19.1 4.9C23 8.8 23 15.1 19.1 19" />
    <circle className="cal-golive-core" cx="12" cy="12" r="2.6" fill="#DC2626" stroke="none" />
  </svg>
);
