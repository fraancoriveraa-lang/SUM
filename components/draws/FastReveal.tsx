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
      <p className="text-xs font-medium tracking-wide text-zinc-400 uppercase">
        Sorteando...
      </p>
      <div className="mt-3 flex min-h-14 w-full items-center justify-center rounded-2xl border border-zinc-700 bg-zinc-950 px-4 py-3">
        <p className="truncate text-xl font-bold text-emerald-300">
          {currentName}
        </p>
      </div>
      <button
        type="button"
        onClick={handleSkip}
        className="mt-3 rounded-xl border border-zinc-700 bg-zinc-900 px-3.5 py-1.5 text-xs font-medium text-zinc-300 transition hover:bg-zinc-800 hover:text-zinc-100"
      >
        Saltar
      </button>
    </div>
  );
}
