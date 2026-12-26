'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import type { DrawPersonSnapshot } from '../../lib/types';

type RouletteWheelProps = {
  participants: DrawPersonSnapshot[];
  winner: DrawPersonSnapshot | null;
  revealed: boolean;
  onRevealComplete: () => void;
  onSkip: () => void;
};

function isSameDrawEntry(
  a: DrawPersonSnapshot,
  b: DrawPersonSnapshot | null
): boolean {
  if (!b) return false;
  if (a.member_id !== null && b.member_id !== null) {
    return a.member_id === b.member_id;
  }
  if (a.member_id === null && b.member_id === null) {
    return (
      a.display_name.trim().toLowerCase() ===
      b.display_name.trim().toLowerCase()
    );
  }
  return false;
}

// Paleta curada de bar/vermutería acorde a Bar luz roja (#151212 / #1E1A1A)
const SLICE_COLORS = [
  '#7A282D', // vino tinto
  '#A64B3A', // terracota cálida
  '#6B5B53', // crema ahumado
  '#3E4F5E', // pizarra cálida
  '#9E7B42', // ocre suave
  '#3D6352', // salvia oscura
  '#6E3B4B', // ciruela vino
  '#7A523B', // madera cálida
];

function polarToCartesian(
  cx: number,
  cy: number,
  radius: number,
  angleDegFromTop: number
) {
  const rad = ((angleDegFromTop - 90) * Math.PI) / 180;
  return {
    x: cx + radius * Math.cos(rad),
    y: cy + radius * Math.sin(rad),
  };
}

function describeSlicePath(
  cx: number,
  cy: number,
  radius: number,
  startDeg: number,
  endDeg: number
): string {
  const start = polarToCartesian(cx, cy, radius, startDeg);
  const end = polarToCartesian(cx, cy, radius, endDeg);
  const largeArc = endDeg - startDeg > 180 ? 1 : 0;

  return [
    `M ${cx} ${cy}`,
    `L ${start.x.toFixed(2)} ${start.y.toFixed(2)}`,
    `A ${radius} ${radius} 0 ${largeArc} 1 ${end.x.toFixed(2)} ${end.y.toFixed(2)}`,
    'Z',
  ].join(' ');
}

function truncateLabel(name: string, maxLen: number): string {
  const trimmed = name.trim();
  if (trimmed.length <= maxLen) return trimmed;
  return `${trimmed.slice(0, maxLen - 1)}…`;
}

export function RouletteWheel({
  participants,
  winner,
  revealed,
  onRevealComplete,
  onSkip,
}: RouletteWheelProps) {
  const count = participants.length;
  const sliceDeg = count > 0 ? 360 / count : 360;

  const targetDeg = useMemo(() => {
    const winnerIndex = Math.max(
      0,
      participants.findIndex((p) => isSameDrawEntry(p, winner))
    );
    const centerDeg = (winnerIndex + 0.5) * sliceDeg;
    const jitter = (Math.random() - 0.5) * sliceDeg * 0.5;
    const finalMod = (((360 - centerDeg + jitter) % 360) + 360) % 360;
    return 5 * 360 + finalMod;
  }, [participants, winner, sliceDeg]);

  const [rotation, setRotation] = useState(0);
  const [instant, setInstant] = useState(false);
  const completedRef = useRef(false);

  useEffect(() => {
    completedRef.current = false;

    const raf1 = requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        setRotation(targetDeg);
      });
    });

    const timer = setTimeout(() => {
      if (!completedRef.current) {
        completedRef.current = true;
        onRevealComplete();
      }
    }, 3200);

    return () => {
      cancelAnimationFrame(raf1);
      clearTimeout(timer);
    };
  }, [targetDeg, onRevealComplete]);

  function handleSkip() {
    if (completedRef.current) return;
    completedRef.current = true;
    setInstant(true);
    setRotation(targetDeg);
    onSkip();
  }

  const cx = 160;
  const cy = 160;
  const r = 148;
  const fontSize = count <= 6 ? 13 : count <= 10 ? 11 : 9.5;
  const maxChars = count <= 6 ? 12 : count <= 10 ? 10 : 8;

  return (
    <div className="flex flex-col items-center">
      <div className="relative mx-auto w-full max-w-[260px] sm:max-w-[280px]">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute top-0 left-1/2 z-10 -translate-x-1/2 -translate-y-1"
        >
          <svg width="26" height="24" viewBox="0 0 26 24">
            <polygon
              points="13,22 2,2 24,2"
              fill="#E3655F"
              stroke="#151212"
              strokeWidth="2.5"
              strokeLinejoin="round"
            />
          </svg>
        </div>

        <svg
          viewBox="0 0 320 320"
          className="h-auto w-full drop-shadow-[0_12px_28px_rgba(0,0,0,0.45)]"
          role="img"
          aria-label="Ruleta del sorteo"
        >
          <g
            style={{
              transform: `rotate(${rotation}deg)`,
              transformOrigin: '160px 160px',
              transition: instant
                ? 'none'
                : 'transform 3.1s cubic-bezier(0.12, 0.86, 0.18, 1)',
            }}
          >
            {participants.map((person, index) => {
              const startDeg = index * sliceDeg;
              const endDeg = (index + 1) * sliceDeg;
              const midDeg = startDeg + sliceDeg / 2;

              let fill = SLICE_COLORS[index % SLICE_COLORS.length];
              if (
                count > 1 &&
                index === count - 1 &&
                fill === SLICE_COLORS[0]
              ) {
                fill = SLICE_COLORS[1];
              }

              const isWinnerHighlighted =
                revealed && isSameDrawEntry(person, winner);

              return (
                <g key={person.member_id ?? `item-${index}-${person.display_name}`}>
                  <path
                    d={describeSlicePath(cx, cy, r, startDeg, endDeg)}
                    fill={fill}
                    stroke="#151212"
                    strokeWidth={isWinnerHighlighted ? 3 : 2}
                    opacity={revealed && !isWinnerHighlighted ? 0.5 : 1}
                  />
                  <g transform={`rotate(${midDeg - 90} ${cx} ${cy})`}>
                    <text
                      x={cx + r * 0.62}
                      y={cy}
                      fill="#F4EFEA"
                      fontSize={fontSize}
                      fontWeight={isWinnerHighlighted ? '700' : '600'}
                      textAnchor="middle"
                      dominantBaseline="central"
                      style={{ userSelect: 'none' }}
                    >
                      {truncateLabel(person.display_name, maxChars)}
                    </text>
                  </g>
                </g>
              );
            })}

            <circle
              cx={cx}
              cy={cy}
              r={22}
              fill="#1E1A1A"
              stroke="#BD3634"
              strokeWidth="3"
            />
          </g>
        </svg>
      </div>

      {!revealed && (
        <button
          type="button"
          onClick={handleSkip}
          className="mt-4 rounded-xl border border-border bg-surface-elevated px-4 py-2 text-xs font-semibold text-text transition hover:border-text-muted/60"
        >
          Saltar
        </button>
      )}
    </div>
  );
}
