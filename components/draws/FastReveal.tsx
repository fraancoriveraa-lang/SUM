'use client';

import { useEffect, useRef, useState } from 'react';
import type { DrawPersonSnapshot } from '../../lib/types';

type FastRevealProps = {
  participants: DrawPersonSnapshot[];
  winners: DrawPersonSnapshot[];
  revealed: boolean;
  onRevealComplete: () => void;
  onSkip: () => void;
};

export function FastReveal({
  participants,
  winners,
  revealed,
  onRevealComplete,
  onSkip,
}: FastRevealProps) {
  const [cursor, setCursor] = useState(0);
  const completedRef = useRef(false);

  useEffect(() => {
    completedRef.current = false;

    const interval = setInterval(() => {
      setCursor((prev) => (prev + 1) % Math.max(1, participants.length));
    }, 85);

    const timer = setTimeout(() => {
      clearInterval(interval);
      if (!completedRef.current) {
        completedRef.current = true;
        onRevealComplete();
      }
    }, 1200);

    return () => {
      clearInterval(interval);
      clearTimeout(timer);
    };
  }, [participants.length, onRevealComplete]);

  function handleSkip() {
    if (completedRef.current) return;
    completedRef.current = true;
    onSkip();
  }

  if (revealed) {
    return null;
  }

  const currentName =
    participants[cursor % Math.max(1, participants.length)]?.display_name ??
    winners[0]?.display_name ??
    '...';

  return (
    <div className="flex flex-col items-center py-4 text-center">
      <p className="text-xs font-semibold tracking-wide text-text-muted uppercase">
        Sorteando
      </p>
      <div className="mt-3 flex min-h-14 w-full items-center justify-center rounded-2xl border border-border bg-bg px-4 py-3">
        <p className="truncate font-display text-xl font-bold text-accent-bright">
          {currentName}
        </p>
      </div>
      <button
        type="button"
        onClick={handleSkip}
        className="mt-4 rounded-xl border border-border bg-surface-elevated px-4 py-2 text-xs font-semibold text-text transition hover:border-text-muted/60"
      >
        Saltar
      </button>
    </div>
  );
}
