import React, { useMemo } from "react";
import { roomAvatarAccent, roomIdenticonBits } from "../shared/identicon";
import type { RoomParticipant } from "../shared/roomTypes";
import { animated, SPRING_POP, useMotionImmediate, useSpring, useTransition } from "./motion";

interface RoomAvatarProps {
  seed: number;
  size?: number;
  speaking?: boolean;
  ringColor?: string;
}

export const RoomAvatar: React.FC<RoomAvatarProps> = ({
  seed,
  size = 24,
  speaking = false,
  ringColor = "#000000",
}) => {
  const { accent, pattern } = useMemo(
    () => ({
      accent: roomAvatarAccent(seed),
      pattern: roomIdenticonBits(seed),
    }),
    [seed],
  );

  const cells: React.ReactElement[] = [];
  const inset = 22;
  const span = 100 - inset * 2;
  const gap = span * 0.06;
  const cell = (span - gap * 4) / 5;

  for (let row = 0; row < 5; row++) {
    for (let col = 0; col < 5; col++) {
      const mirroredCol = col < 3 ? col : 4 - col;
      const bitIndex = row * 3 + mirroredCol;
      if (((pattern >>> bitIndex) & 1) === 1) {
        const soft = (row === 2 && mirroredCol === 2) || bitIndex % 4 === 0;
        cells.push(
          <rect
            key={`${row}-${col}`}
            x={inset + col * (cell + gap)}
            y={inset + row * (cell + gap)}
            width={cell}
            height={cell}
            rx={cell * 0.35}
            fill={accent}
            fillOpacity={soft ? 0.5 : 1}
          />,
        );
      }
    }
  }

  const immediate = useMotionImmediate();
  const speakSpring = useSpring({
    scale: speaking ? 1.07 : 1,
    config: SPRING_POP,
    immediate,
  });

  return (
    <animated.span
      style={{
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        width: size,
        height: size,
        borderRadius: 999,
        padding: 1.5,
        background: speaking ? "#C4F564" : ringColor,
        boxShadow: speaking ? "0 0 0 1px #C4F564" : "none",
        flexShrink: 0,
        transform: speakSpring.scale.to((s) => `scale(${s})`),
      }}
    >
      <svg
        width={size - 3}
        height={size - 3}
        viewBox="0 0 100 100"
        style={{ borderRadius: 999, display: "block" }}
      >
        <circle cx="50" cy="50" r="49" fill="#151715" stroke="#2C2E2C" strokeWidth="2.5" />
        {cells}
      </svg>
    </animated.span>
  );
};

interface RoomAvatarStackProps {
  participants: RoomParticipant[];
  activeSpeakerId?: string | null;
  maxVisible?: number;
  size?: number;
}

export const RoomAvatarStack: React.FC<RoomAvatarStackProps> = ({
  participants,
  activeSpeakerId,
  maxVisible = 3,
  size = 24,
}) => {
  const immediate = useMotionImmediate();
  const visible = participants.slice(0, maxVisible);
  const overflow = Math.max(0, participants.length - visible.length);

  const avatarTransitions = useTransition(visible, {
    keys: (p) => p.id,
    initial: { opacity: 1, scale: 1 },
    from: { opacity: 0, scale: 0.55 },
    enter: { opacity: 1, scale: 1 },
    leave: { opacity: 0, scale: 0.55 },
    config: SPRING_POP,
    immediate,
  });

  if (participants.length === 0) return null;

  return (
    <span style={{ display: "inline-flex", alignItems: "center" }}>
      {avatarTransitions((anim, p, _state, idx) => (
        <animated.span
          style={{
            display: "inline-flex",
            marginLeft: idx === 0 ? 0 : -6,
            zIndex: Math.max(1, visible.length - idx),
            opacity: anim.opacity,
            transform: anim.scale.to((s) => `scale(${s})`),
          }}
        >
          <RoomAvatar
            seed={p.avatarSeed}
            size={size}
            speaking={Boolean(activeSpeakerId && p.id === activeSpeakerId)}
          />
        </animated.span>
      ))}
      {overflow > 0 && (
        <span
          className="cal-tabular"
          style={{
            marginLeft: -5,
            height: size,
            padding: "0 6px",
            borderRadius: 999,
            background: "#232323",
            border: "1px solid #2A2A2A",
            color: "#A3A3A3",
            fontSize: 11,
            fontWeight: 600,
            display: "inline-flex",
            alignItems: "center",
          }}
        >
          +{overflow}
        </span>
      )}
    </span>
  );
};
