'use client';

import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import type { MathEvalResult } from '../../lib/math-input';

type MathOperatorBarProps = {
  onInsert: (symbol: string) => void;
  activeLabel?: string;
  previewText?: string | null;
  previewStatus?: MathEvalResult['status'];
  hasOperator?: boolean;
};

const OPERATORS = ['+', '-', '×', ':', '(', ')'] as const;

export function MathOperatorBar({
  onInsert,
  activeLabel,
  previewText = null,
  previewStatus = 'empty',
  hasOperator = false,
}: MathOperatorBarProps) {
  const [mounted, setMounted] = useState(false);
  const [keyboardBottom, setKeyboardBottom] = useState(0);

  useEffect(() => {
    setMounted(true);

    function updatePosition() {
      const vv = window.visualViewport;
      if (!vv) {
        setKeyboardBottom(0);
        return;
      }
      const offset = Math.max(
        0,
        Math.round(window.innerHeight - (vv.height + vv.offsetTop))
      );
      setKeyboardBottom(offset);
    }

    updatePosition();

    const vv = window.visualViewport;
    vv?.addEventListener('resize', updatePosition);
    vv?.addEventListener('scroll', updatePosition);
    window.addEventListener('resize', updatePosition);

    return () => {
      vv?.removeEventListener('resize', updatePosition);
      vv?.removeEventListener('scroll', updatePosition);
      window.removeEventListener('resize', updatePosition);
    };
  }, []);

  if (!mounted || typeof document === 'undefined') {
    return null;
  }

  const showPreviewLine =
    (hasOperator && (previewStatus === 'ok' || previewStatus === 'pending')) ||
    previewStatus === 'invalid';

  return createPortal(
    <div
      role="toolbar"
      aria-label="Operadores matemáticos"
      style={{
        position: 'fixed',
        left: 0,
        right: 0,
        bottom: `${keyboardBottom}px`,
        zIndex: 60,
        paddingBottom:
          keyboardBottom === 0
            ? 'max(0.5rem, env(safe-area-inset-bottom))'
            : '0.5rem',
      }}
      className="border-t border-zinc-700/90 bg-zinc-900/95 px-3 pt-2 shadow-[0_-8px_24px_rgba(0,0,0,0.45)] backdrop-blur"
    >
      <div className="mx-auto w-full max-w-md space-y-1.5">
        {showPreviewLine && (
          <div className="flex items-center justify-between gap-2 px-1 text-xs">
            <span className="truncate text-zinc-400">
              {activeLabel || 'Cuenta'}
            </span>
            {previewStatus === 'ok' && previewText ? (
              <span className="shrink-0 font-semibold tabular-nums text-emerald-400">
                = {previewText}
              </span>
            ) : previewStatus === 'pending' ? (
              <span className="shrink-0 text-zinc-500">Escribiendo...</span>
            ) : (
              <span className="shrink-0 font-medium text-red-400">
                Cuenta inválida
              </span>
            )}
          </div>
        )}

        <div className="grid grid-cols-6 gap-1.5">
          {OPERATORS.map((symbol) => (
            <button
              key={symbol}
              type="button"
              tabIndex={-1}
              onPointerDown={(e) => e.preventDefault()}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => onInsert(symbol)}
              className="rounded-xl border border-zinc-700/80 bg-zinc-800 py-2 text-center text-base font-semibold text-zinc-100 transition active:scale-95 active:bg-zinc-700"
            >
              {symbol}
            </button>
          ))}
        </div>
      </div>
    </div>,
    document.body
  );
}
