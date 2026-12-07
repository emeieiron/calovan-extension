import React from "react";

interface CalovanLogoProps {
  size?: number;
  framed?: boolean;
  color?: string;
  className?: string;
}

/**
 * Official Calovan brand mark (three ascending diagonal rounded-cap bars).
 * Matches `flare-site/public/favicon.svg` and `flare/assets/logo.svg`.
 */
export const CalovanLogo: React.FC<CalovanLogoProps> = ({
  size = 20,
  framed = true,
  color = "#C4F564",
  className,
}) => {
  if (framed) {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 48 48"
        fill="none"
        aria-hidden="true"
        className={className}
        style={{ display: "block", flexShrink: 0 }}
      >
        <rect
          x="0.75"
          y="0.75"
          width="46.5"
          height="46.5"
          rx="12"
          fill="#000000"
          stroke="rgba(196,245,100,0.28)"
          strokeWidth="1.5"
        />
        <path
          d="m10 35 8-15m1 15 8-19m1 19 8-23"
          fill="none"
          stroke={color}
          strokeWidth="4.2"
          strokeLinecap="round"
        />
      </svg>
    );
  }

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 40 40"
      fill="none"
      aria-hidden="true"
      className={className}
      style={{ display: "block", flexShrink: 0 }}
    >
      <path
        d="M6 32.8 15.6 14.4M16.4 32.8 26 10.4M26.8 32.8 36.4 6.4"
        stroke={color}
        strokeWidth="4.2"
        strokeLinecap="round"
      />
    </svg>
  );
};
